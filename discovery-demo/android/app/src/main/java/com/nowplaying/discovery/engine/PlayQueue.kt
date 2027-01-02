package com.nowplaying.discovery.engine

import kotlin.random.Random
import java.text.Normalizer

/**
 * The service's queue: the songs it was asked to play, which one is current, and what comes next
 * under repeat and shuffle. Pure Kotlin so the rules are tested on the JVM.
 *
 * Automatic choices prefer [isPlayable] songs (held on the phone or the linked server). In order,
 * PLAY-IN-ORDER-001 (owner, 2026-12-05: "let the song play in order while it downloads from the selected
 * platform") also takes a [canStream] song in its turn, which the service streams while its file downloads.
 * Explicit selection can choose an unready song, which the service waits for.
 *
 * Shuffle plays every ready song once per round. Heard keys survive library pushes, metadata
 * refreshes, reordering and explicit selection; newly ready songs get a turn before repeats.
 * The following round is drawn in advance so peeks are stable and non-consuming for the mixer.
 *
 * SHUFFLE-STAY-001 (owner, 2026-11-24): "the song should stay in the queue but the song shouldnt be
 * played again if other songs in the queue havent been played once". A played song is never removed
 * from [items]: it only waits out the round. Repeat semantics are unchanged (repeat off waits at the
 * end of a play-once round; only repeat all opens a fresh one).
 */
class PlayQueue<T>(
  private val keyOf: (T) -> String,
  private val isPlayable: (T) -> Boolean,
  private val random: Random = Random.Default,
  /**
   * SHUFFLE-ONCE-001 (owner, 2026-11-24: "shuffle should only play a song once before finding a new song"): a song the
   * page marks as heard before (the now playing queue's songs finished or skipped in any session). Under shuffle such a
   * song is held back for the first round. AA-SHUFFLE-ONCE-001 (owner, 2026-11-25: "Shuffle on android auto replayed
   * songs that were already played in the queue"): every shuffled list, page-fed or car-fed, plays each song once; with
   * repeat off it then waits (Next included) instead of drawing a new round over songs already played.
   */
  private val heardBefore: (T) -> Boolean = { false },
  /** ARTIST-RUN-001: the artist credit of a song, for the four-in-a-row limit of the now playing queue's shuffle. */
  private val artistOf: (T) -> String = { "" },
  /** PLAY-IN-ORDER-001: a song not on the phone yet that can play from its source while it downloads. */
  private val canStream: (T) -> Boolean = { false },
  /**
   * AA-SHUFFLE-ONCE-001: the song itself, apart from the id it was chosen under. The same song reaches the
   * queue under different ids - scoped `list|song` from a car browse, plain `song.id` from a page push - and a
   * round must count it once however it arrived, or a library refresh mid-round replays songs already played.
   * [keyOf] still addresses entries for callers (select, remove, media3); this decides what counts as played.
   */
  private val identityOf: (T) -> String = keyOf,
  /**
   * SHUFFLE-WINDOW-001 (owner, 2026-12-09): "Once a song has played by shuffle ensure that song can't be played again
   * for atleast 20-30 minutes, even if the app is closed or restarted or on android auto." When this song last played
   * under shuffle (wall clock), out of the persisted ledger; null when it never did.
   */
  private val shuffledAt: (T) -> Long? = { null },
  /** SHUFFLE-WINDOW-001: records a song made current while shuffle is on. */
  private val onShuffled: (T) -> Unit = {},
  /** SHUFFLE-WINDOW-001: the window itself; 0 turns it off. */
  private val shuffleWindowMs: Long = 0L,
  private val keepDiscoverOrder: () -> Boolean = { false },
  private val clock: () -> Long = System::currentTimeMillis,
) {
  /** ARTIST-RUN-001: the artists (artistKey) of the last songs made current, oldest first. */
  private val playedArtists = ArrayDeque<String>()
  private var lastPlayedKey: String? = null
  /**
   * SESSION-PLAYED-001 (owner, 2026-11-28): every song made current since this queue began, across rounds. The round's
   * heard set resets each round and the page's heard-before marks are history, so neither says what actually played.
   * A new round, and the fallback fetch, prefer songs outside this set before any repeat.
   */
  private val sessionPlayed = LinkedHashSet<String>() // insertion order, so a bounded save keeps the newest
  /**
   * CAR-PREV-HISTORY-001 (owner, 2026-12-06): "when I have the back button on in shuffle it doesn't go back to the
   * song I was last playing, it goes back to some other random song". Previous used to walk backwards through the
   * round's drawn order, but mood re-arrangements ([arrangeRound]), fetchable jumps ([advanceFetchable]), round
   * commits and shuffle re-deals all rewrite that order, so the song sitting behind the current one in it is rarely
   * the song that actually played. This is the real trail: every song made current, in the order they played,
   * consecutive repeats folded. Previous walks it, newest first, exactly as the page's own historyStep does. Where the
   * walk currently is ([trailAt]) is what tells the two buttons apart: Back moves it, Next walks it forward again.
   */
  private val trail = ArrayList<String>()
  /**
   * FORWARD-HISTORY-001 (owner, 2026-12-06: "the forward button does not go back forward to the same song if the user
   * pressed the back button"): where in [trail] the song playing sits. [previous] moves it back and leaves what it
   * walked past in place, so the next Next press returns to exactly the song the listener left. Any other play is a
   * new pick, which first drops whatever was ahead of the position — the two buttons walk one history, both ways.
   */
  private var trailAt = -1
  private fun fresh(i: Int): Boolean = identityOf(items[i]) !in sessionPlayed
  /** The candidates not yet played this session, or all of them once every one has played. */
  private fun preferFresh(indices: List<Int>): List<Int> = indices.filter { fresh(it) }.ifEmpty { indices }
  /**
   * [at] is the trail position of a song the listener walked back to ([previous], [trailForward]); any other play is a
   * new pick, which abandons the songs ahead of the position as a new branch of the history.
   */
  private fun played(i: Int, at: Int = -1) {
    staged = false
    if (replay.isNotEmpty()) {
      if (identityOf(items[i]) !in replay && identityOf(items[i]) != lastPlayedKey) replay.clear()
      else for (p in 0..i) replay.remove(identityOf(items[p]))
    }
    // One song is one play, however many paths (set, select, advance) make it current.
    val key = identityOf(items[i])
    // SHUFFLE-WINDOW-001: the ledger is written here, the one place every path (page, car, Next, auto-advance)
    // passes through, so a skip counts as a play and nothing reaches the listener twice inside the window.
    if (shuffle) onShuffled(items[i])
    sessionPlayed += key
    if (at >= 0) trailAt = at
    else if (trail.getOrNull(trailAt) != key) {
      while (trail.size > trailAt + 1) trail.removeAt(trail.size - 1)
      trail += key
      while (trail.size > TRAIL_MAX) trail.removeAt(0)
      trailAt = trail.size - 1
    }
    if (key == lastPlayedKey) return
    lastPlayedKey = key
    playedArtists.addLast(artistKey(artistOf(items[i])))
    while (playedArtists.size > MAX_ARTIST_RUN) playedArtists.removeFirst()
  }
  /** The artist of the last MAX_ARTIST_RUN songs when they were all by one artist, else "". */
  private fun runArtist(): String {
    if (playedArtists.size < MAX_ARTIST_RUN) return ""
    val a = playedArtists.first()
    return if (a.isNotEmpty() && playedArtists.all { it == a }) a else ""
  }
  /**
   * SHUFFLE-ONCE-001: the list is the now playing queue, whose songs play once under shuffle (the page says so, and a
   * list whose songs carry heard marks is one too, so a queue restored without the page keeps the rule).
   */
  var playsOnce = false
    set(value) {
      if (field == value) return
      field = value
      replay.clear()
      // WP7-ORDER-001: whose order applies has changed; the round is not restarted. SHUFFLE-TOGGLE-REDRAW-001: but a
      // queue that already owns its order (the listener toggled shuffle on) keeps the order a toggle just dealt — a
      // page push that only now says "this is the now playing queue" must not throw that fresh deal away and put the
      // page's list order back.
      if (shuffle && !ownOrder) rebuildOrder()
    }
  /** AA-SHUFFLE-ONCE-001: shuffle always plays each song once per round; only repeat all opens another round. */
  private val once: Boolean get() = shuffle || playsOnce
  /**
   * WP7-ORDER-001: the page's now playing queue arrives already shuffled by the page, so the queue plays it in the
   * list's order instead of drawing its own. A saved list (no page saying it plays once) keeps the native shuffle.
   *
   * WP7-ORDER-001 no longer holds once shuffle is toggled (owner, 2026-12-02: "shuffle should re shuffle the queue in
   * a unique order everytime its turnt on and off"): from the moment shuffle is switched on for the page's now playing
   * queue, the queue draws and keeps its OWN order (SHUFFLE-TOGGLE-REDRAW-001), so every later toggle deals a fresh
   * one and a page push cannot put the list's order back.
   */
  private val listOrdered: Boolean get() = shuffle && playsOnce && !ownOrder
  /** SHUFFLE-TOGGLE-REDRAW-001: the listener turned shuffle on for a populated queue, so the queue owns the order. */
  private var ownOrder = false
  /**
   * SHUFFLE-STAY-001 (owner, 2026-11-24): "the song should stay in the queue but the song shouldnt be played again if
   * other songs in the queue havent been played once". The page's heard-on-record marks hold a song back for the first
   * round only (it comes after the unheard ones), so a later round is not stuck replaying the same few songs.
   */
  private var firstRound = true
  /** SHUFFLE-STAY-001: this song has had its turn in this round, so another song goes first. It stays in [items]. */
  private fun playedThisRound(i: Int): Boolean = i == index || (blocked(items[i]) && !replaying(identityOf(items[i])))

  // A listener selecting an earlier row reopens its suffix for this walk
  // only. Preserve every history marker for future discoveries and shuffle.
  private val replay = mutableSetOf<String>()
  fun replaying(id: String): Boolean = !shuffle && playsOnce && id in replay
  fun beginWalk(at: Int) {
    replay.clear()
    if (!shuffle && playsOnce && at in items.indices) {
      for (i in at until items.size) replay.add(identityOf(items[i]))
    }
  }

  // Keep the peer's history separately from local plays: stale phone snapshots and new
  // copies from the downloader can omit a Docker heard flag, including across restarts.
  private val peerHeard = linkedSetOf<String>()
  private fun rememberPeers(entries: List<T>) {
    for (item in entries) if (heardBefore(item)) peerHeard += identityOf(item)
  }

  private fun blocked(item: T): Boolean {
    val id = identityOf(item)
    return id in heard || (firstRound && (id in sessionPlayed || id in peerHeard || heardBefore(item) || windowBlocked(item)))
  }

  /**
   * SHUFFLE-WINDOW-001: a song that played under shuffle inside the window waits, however fresh its round looks —
   * a new round resets the heard set, which is exactly how a short queue started repeating within minutes.
   */
  private fun windowBlocked(item: T): Boolean {
    if (!shuffle || shuffleWindowMs <= 0L) return false
    val whenPlayed = shuffledAt(item) ?: return false
    return clock() - whenPlayed < shuffleWindowMs
  }

  /** The item carrying [identity], for callers that hold only a key. */
  private fun indexOf(identity: String): Int = items.indexOfFirst { identityOf(it) == identity }

  /** ONE is the old id for infinite song repeat; ALL survives only for legacy saved states. */
  enum class Repeat { OFF, ONE, ALL, ONCE, TWICE }

  val repeatsSong: Boolean get() = repeat == Repeat.ONE || repeat == Repeat.ONCE || repeat == Repeat.TWICE
  /** A decoder-confirmed end has started one more full play; show the number still owed. */
  fun consumeRepeat(): Repeat {
    repeat = when (repeat) { Repeat.TWICE -> Repeat.ONCE; Repeat.ONCE -> Repeat.OFF; else -> repeat }
    return repeat
  }

  var items: List<T> = emptyList()
    private set
  /** Index into [items] of the current song, or -1 when there is none. */
  var index: Int = -1
    private set
  var repeat: Repeat = Repeat.OFF
    set(value) { if (field != value) { field = value; version++; onRepeatChanged?.invoke() } }
  /** Told of every change, including the ones made here: a count used up, or dropped with its song. */
  var onRepeatChanged: (() -> Unit)? = null
  var shuffle: Boolean = false
    set(value) {
      if (field == value) return
      replay.clear()
      field = value
      // SHUFFLE-TOGGLE-REDRAW-001 (owner, 2026-12-02): "shuffle should re shuffle the queue in a unique order
      // everytime its turnt on and off". A toggle re-deals a fresh order: for the page's now playing queue the queue
      // draws its own from here on (WP7-ORDER-001 left the page's list order standing, so the toggle had nothing to
      // reorganise), and switching it off puts the list's own order back.
      //
      // ownOrder is set from `value` and a populated queue ONLY — deliberately NOT gated on playsOnce. The page's
      // push (EnginePlayer.libraryChanged) writes the list, then `shuffle`, then `playsOnce` (its `once` flag is the
      // Discover-shuffle flag, false while the listener plays from a saved list or an album). Gating on playsOnce read
      // it a push behind the shell's own write, so ownOrder stayed false at the toggle, listOrdered then flipped true
      // on a later push, and the queue played the page's list order again: every toggle drew nothing the listener
      // could see. Without the gate the draw the toggle made always stands while shuffle is on.
      ownOrder = value && items.isNotEmpty()
      // Toggling the mode is not a new round: songs already played this round stay played.
      rebuildOrder()
    }

  /** Explicit press only. A page synchronising the mode must never redraw the round. */
  fun reshuffle() {
    if (!shuffle) { shuffle = true; return }
    val previous = peekNextPressed()
    if (trailAt >= 0) trail.subList(trailAt + 1, trail.size).clear()
    ownOrder = true
    rebuildOrder()
    // Move a repeated first pick behind its peers. findNext still enforces readiness,
    // listening windows, artist limits and the no-replay rule.
    if (previous != null && peekNextPressed() == previous) {
      order = order.filterNot { it == previous } + previous
    }
  }

  /** Bumped by every change of items, current song, mode or round, so a saver can skip unchanged state. */
  var version: Long = 0
    private set

  /**
   * NATIVE-COLD-STATE-001: the round by key (not index), so a restored queue carries on the same
   * shuffle round instead of starting a new one after the process died.
   */
  data class Control(
    val index: Int,
    val repeat: Repeat,
    val shuffle: Boolean,
    val order: List<String>,
    val nextRound: List<String>,
    val heard: List<String>,
    /** SESSION-PLAYED-001: every song played since the queue began, across rounds, oldest first. Absent in older saves. */
    val played: List<String> = emptyList(),
    /** CAR-PREV-HISTORY-001: the order songs actually played in, consecutive repeats folded. Absent in older saves. */
    val trail: List<String> = emptyList(),
    /** A preview needs a Media3 index, but it has no listening position to publish. */
    val staged: Boolean = false,
    val peerHeard: List<String> = emptyList(),
  )

  /**
   * Counts only, for a stalled Next: the log truncates long item lists, so these say why nothing is open.
   * open = playable and not yet played this round (the set findNext draws from).
   */
  fun stallSummary(): String {
    val playable = items.indices.count { isPlayable(items[it]) }
    val open = items.indices.count { isPlayable(items[it]) && !playedThisRound(it) }
    val inHeard = items.indices.count { identityOf(items[it]) in heard }
    val held = if (firstRound) items.indices.count { heardBefore(items[it]) } else 0
    val inOrder = order.toHashSet().size
    return "items=${items.size} playable=$playable open=$open inHeard=$inHeard heldByHeardBefore=$held " +
      "firstRound=$firstRound orderDistinct=$inOrder nextRound=${nextRound.size} heard=${heard.size}"
  }

  /** SESSION-PLAYED-001: a new listening session forgets what played before; the song now current counts as its first. */
  fun newSession() {
    if (staged) return
    sessionPlayed.clear()
    // An idle timeout resets session preferences, but does not start a new shuffle round.
    current?.let { sessionPlayed += identityOf(it); heard += identityOf(it) }
    version++
  }

  fun playedForPage(): List<String> = if (shuffle) heard.toList() else sessionPlayed.toList()

  fun control(): Control = Control(
    index, repeat, shuffle,
    order.map { identityOf(items[it]) }, nextRound.map { identityOf(items[it]) }, heard.toList(),
    sessionPlayed.toList(),
    trail.toList(),
    staged,
    peerHeard.toList(),
  )

  /**
   * Put back [items] with a saved [c]. Saved keys keep their places; a key no longer present is
   * dropped from the order (heard keys stay until the round ends, as in [set]); an item the saved
   * order lacks is appended, drawn at random only under shuffle. Nothing here starts a new round.
   */
  fun restore(items: List<T>, c: Control) {
    replay.clear()
    peerHeard.clear()
    peerHeard += c.peerHeard
    rememberPeers(items)
    staged = c.staged && items.isNotEmpty()
    this.items = items
    index = if (items.isEmpty()) -1 else c.index.coerceIn(0, items.size - 1)
    repeat = c.repeat
    shuffle = c.shuffle // its rebuild is replaced below by the saved round
    heard.clear()
    version++
    if (items.isEmpty()) { order = emptyList(); nextRound = emptyList(); return }
    val byKey = HashMap<String, Int>()
    items.indices.forEach { byKey.putIfAbsent(identityOf(items[it]), it) }
    fun remap(keys: List<String>): List<Int> {
      val seen = HashSet<Int>()
      val kept = keys.mapNotNull { byKey[it] }.filter { seen.add(it) }
      val rest = items.indices.filter { it !in seen }
      return kept + if (c.shuffle) rest.shuffled(random) else rest
    }
    order = if (c.shuffle) remap(c.order) else items.indices.toList()
    nextRound = if (c.shuffle) remap(c.nextRound) else items.indices.toList()
    heard += c.heard
    if (!staged) current?.let { heard += identityOf(it) }
    // SESSION-PLAYED-001: songs played in earlier rounds stay played after a restart. An older save has no played
    // list, so its round's heard keys are the most that is known.
    sessionPlayed.clear()
    sessionPlayed += c.played
    sessionPlayed += heard
    // CAR-PREV-HISTORY-001: an older save has no trail; its session list is the closest record of the play order.
    trail.clear()
    val currentId = identityOf(items[index])
    // Legacy played sets are not an explicit Previous action. Never infer
    // forward navigation from the ordering of a remote or older heard set.
    c.trail.ifEmpty { c.played.takeWhile { it != currentId } + currentId }
      .takeLast(TRAIL_MAX).forEach { if (trail.lastOrNull() != it) trail += it }
    // FORWARD-HISTORY-001: where the song playing sits in the restored trail; a song it does not hold (an older save)
    // leaves Previous walking the trail's end, as before.
    trailAt = if (staged) -1 else trail.indexOfLast { it == currentId }
  }

  /**
   * CAR-SKIP-002 (owner, 2026-11-28: "the skip button on android auto does not work after a while").
   *
   * The round as a timeline: the songs already behind the listener, the song playing, then the songs
   * a press can still reach, in the order the round will reach them. Android Auto is a Media3
   * controller and works out for itself whether a next song exists, from the published timeline
   * alone — [androidx.media3.common.BasePlayer.seekToNext] then drops the press before this app ever
   * sees it. Published in the list's own order, a shuffled round whose song happens to sit on the
   * last row therefore looks finished, and the car's Next goes dead while songs are still unplayed.
   *
   * So the published order must BE the play order. A song is "still reachable" by exactly the test
   * [findNext] applies, plus [canFollow] for one that is not on the phone yet but can still be
   * streamed ([advanceFetchable]); everything else sits behind the song playing, where it cannot
   * promise the car a next song this round has no intention of playing.
   */
  fun roundTimeline(canFollow: (T) -> Boolean = { false }, keepNext: Boolean = false, cued: String? = null): List<Int> {
    val at = index
    val drawn = order.filter { it in items.indices }.distinct()
    val seen = drawn.toHashSet()
    val all = drawn + items.indices.filter { it !in seen }
    // Same rule as findNext's open list (playedThisRound covers both the round's heard set and the
    // first-round heard-before marks), so the published timeline can never offer a next findNext refuses.
    val linked = orderedDiscover
    fun reachable(i: Int) = i != at &&
      !playedThisRound(i) &&
      (linked || isPlayable(items[i]) || canStream(items[i]) || canFollow(items[i]))
    val reach = all.filter(::reachable)
    // Respect the phone's cue and the same history, artist and cooldown rules as Next.
    val first = cued?.let { key -> reach.firstOrNull { identityOf(items[it]) == key } } ?: peekNextPressed()
    val (local, waiting) = reach.partition { isPlayable(items[it]) }
    val (streams, pending) = waiting.partition { canStream(items[it]) }
    val ranked = if (linked) reach else listOf(local, streams, pending).flatMap { tier ->
      val (new, old) = tier.partition(::fresh)
      new + old
    }
    val ahead = (listOfNotNull(first) + ranked)
      .distinct().filter { it != at }.toMutableList()
    // CAR-SKIP-003 (owner, 2026-11-28): "ensure the skip button always works on android auto ... after hours of
    // listening on discover the skip button no longer works". With every song of the round played, nothing is ahead
    // and the car drops Next itself, for good. The app can still answer that press — it finds more songs for the
    // listening mood and plays the first one (AA-NEXT-DRY-001) — so while a caller can answer, one window stays
    // published after the song playing. It changes nothing about what plays automatically ([findNext] is untouched):
    // the window is the song a fresh round would open with, so the car's queue view stays truthful.
    if (keepNext && ahead.isEmpty() && at in items.indices) {
      val window = peekAfterEnd()?.takeIf { it != at }
        ?: all.firstOrNull { it != at && (isPlayable(items[it]) || canFollow(items[it])) }
      if (window != null) ahead += window
    }
    val aheadSet = ahead.toHashSet()
    val behind = all.filter { it != at && it !in aheadSet }
    return if (at in items.indices) behind + at + ahead else behind + ahead
  }

  /** This round's play order (indices into [items]); under shuffle the current song comes first. */
  private var order: List<Int> = emptyList()
  /** The round after this one, drawn in advance. */
  private var nextRound: List<Int> = emptyList()
  // Keep removed keys until the round ends: removing/re-adding a heard song is not a new turn.
  private val heard = mutableSetOf<String>()

  val current: T? get() = items.getOrNull(index)

  /** Media3 needs a selection before the first Play. A library preview is not a listen. */
  var staged = false
    private set

  fun stage(entries: List<T>) {
    replay.clear()
    check(items.isEmpty() || staged)
    staged = entries.isNotEmpty()
    items = entries
    if (entries.isEmpty()) {
      sessionPlayed.clear()
      peerHeard.clear()
      trail.clear()
      trailAt = -1
    }
    rememberPeers(entries)
    index = if (staged) 0 else -1
    startRound()
  }

  /** A sync can remove the paused selection without starting a fresh round.
   * Stage an unheard preview and leave the recording uncounted until Play. */
  fun stageLinked(entries: List<T>, committed: List<String> = emptyList()) {
    if (entries.isEmpty()) { set(emptyList(), -1); return }
    if (!shuffle) { set(emptyList(), -1); stage(entries); return }
    // The account already filtered this exact preview for history. A stale
    // peer flag retained across a process restart must not reorder it. Keep
    // local plays, explicit replay, and any newer marks in the incoming rows.
    if (orderedDiscover && committed.isNotEmpty() &&
        entries.take(committed.size).map(identityOf) == committed) {
      peerHeard.removeAll(committed.toSet())
    }
    val saved = control()
    rememberPeers(entries)
    val open = entries.indices.filterNot { blocked(entries[it]) }
    val first = if (orderedDiscover) open.firstOrNull() ?: 0 else
      open.firstOrNull { isPlayable(entries[it]) } ?: open.firstOrNull { canStream(entries[it]) } ?: open.firstOrNull() ?: 0
    restore(entries, saved.copy(index = first, staged = true, order = entries.map(identityOf), nextRound = emptyList()))
  }

  /** INPUT-FIRST-001: the ordered Discover controller timeline already has
   * the row at hand. Avoid a linear identity search for every row on every
   * Media3 invalidation. Peer history remains scoped to recording identity. */
  internal fun sequentialTimeline(): List<Int> {
    val at = index
    if (at !in items.indices) return items.indices.toList()
    val result = ArrayList<Int>(items.size)
    result.add(at)
    for (offset in 1 until items.size) {
      val i = (at + offset) % items.size
      val row = items[i]
      val id = identityOf(row)
      if (!once || replaying(id) || (id !in sessionPlayed && !blocked(row))) result.add(i)
    }
    return result
  }

  /** Only page echoes may be elided. Explicit selections still call set. */
  internal fun mirror(entries: List<T>, at: Int) {
    if (!staged && index == at && items == entries) return
    set(entries, at)
  }

  fun set(items: List<T>, startIndex: Int) {
    val old = this.items
    val oldKey = current?.let(identityOf)
    val oldOrder = order.map { identityOf(old[it]) }
    val oldNext = nextRound.map { identityOf(old[it]) }
    version++
    this.items = items
    index = if (items.isEmpty()) -1 else startIndex.coerceIn(0, items.size - 1)
    // AA-SHUFFLE-NO-REPEAT-001: a push that keeps the song playing (the page waking with its own copy of the queue) is
    // the same listening, however much the list differs: what has played stays played. Only a list chosen with another
    // song (a different playlist) starts its own history and round.
    val carriesOn = !staged && oldKey != null && items.isNotEmpty() && identityOf(items[index]) == oldKey
    val continuing = carriesOn || (old.isNotEmpty() && items.isNotEmpty() && sameList(old, items))
    staged = false
    if (!continuing) {
      replay.clear()
      peerHeard.clear()
      sessionPlayed.clear()
      trail.clear()
      trailAt = -1
      playedArtists.clear()
      lastPlayedKey = null
    }
    rememberPeers(items)
    if (oldKey != null && current?.let(identityOf) != oldKey && (repeat == Repeat.ONCE || repeat == Repeat.TWICE)) repeat = Repeat.OFF
    if (items.isEmpty()) {
      heard.clear()
      order = emptyList()
      nextRound = emptyList()
      return
    }
    // A genuinely different list (a car or phone picking another playlist) is a new round.
    // Library pushes, page loads, adds and removals of the same list keep what was heard.
    if (!continuing) {
      startRound()
      played(index)
      return
    }
    if (!shuffle || listOrdered) {
      if (!carriesOn) played(index)
      // WP7-ORDER-001: the page's now playing queue is played in the list's order, which the page shuffled itself.
      rebuildOrder()
      return
    }
    // Preserve random order by identity, not position. Only genuinely new keys need a draw.
    val byKey = HashMap<String, Int>()
    items.indices.forEach { byKey.putIfAbsent(identityOf(items[it]), it) }
    fun remap(keys: List<String>): List<Int> {
      val seen = HashSet<Int>()
      val kept = keys.mapNotNull { byKey[it] }.filter { seen.add(it) }
      return kept + items.indices.filter { it !in seen }.shuffled(random)
    }
    order = remap(oldOrder)
    nextRound = remap(oldNext)
    // set() also serves page loads and controller choices, not only library pushes.
    if (!carriesOn) {
      val chosen = index
      index = byKey[oldKey] ?: -1
      select(chosen)
    }
  }

  /** Swap in fresh copies of the same songs (same keys, same positions) without disturbing the order or the round. */
  fun refresh(items: List<T>): Boolean {
    if (items.size != this.items.size || items.indices.any { keyOf(items[it]) != keyOf(this.items[it]) }) return false
    rememberPeers(items)
    this.items = items
    version++
    return true
  }

  /** Jump to a song of the queue by its key. Returns false when it is not in the queue. */
  fun select(key: String): Boolean = select(items.indexOfFirst { keyOf(it) == key })

  fun selectIdentity(identity: String): Boolean = select(indexOf(identity))

  /** Explicit replay is allowed, but must not erase what automatic shuffle already played. */
  fun select(i: Int): Boolean {
    if (i !in items.indices) return false
    if (i < index && !shuffle && playsOnce && playedThisRound(i)) beginWalk(i)
    if (i != index && (repeat == Repeat.ONCE || repeat == Repeat.TWICE)) repeat = Repeat.OFF
    if (shuffle) {
      // Native natural-end and blend handoffs also select the peek. Commit that prepared round,
      // just as advance() would, instead of redrawing the rest after each song.
      val next = findNext(wrap = true)
      if (next?.first == i && next.second) commitRound(i)
    }
    heard += identityOf(items[i])
    index = i
    played(i)
    version++
    return true
  }

  /**
   * CAR-MOOD-001: under shuffle the next songs come from this round's drawn order, not the list's.
   * [roundAhead] names the songs of the round still to come, in play order; [arrangeRound] plays the
   * ones [keys] names in that order, in the same slots. Songs heard this round never move back.
   */
  fun roundAhead(): List<String> {
    if (!shuffle) return emptyList()
    return order.filterNot(::playedThisRound).map { keyOf(items[it]) }
  }

  fun arrangeRound(keys: List<String>): Boolean {
    if (!shuffle) return false
    val rank = HashMap<String, Int>()
    keys.forEachIndexed { i, k -> rank.putIfAbsent(k, i) }
    val slots = order.indices.filter {
      val e = items[order[it]]
      keyOf(e) in rank && identityOf(e) !in heard && order[it] != index
    }
    if (slots.size < 2) return false
    val sorted = slots.map { order[it] }.sortedBy { rank[keyOf(items[it])] }
    val next = order.toMutableList()
    slots.forEachIndexed { j, s -> next[s] = sorted[j] }
    if (next == order) return false
    order = next
    version++
    return true
  }

  /** On a natural end, repeat this song while extra plays remain; then move to the next. */
  /**
   * AA-SHUFFLE-NO-REPEAT-001: under shuffle, the song with this identity has already had its turn (this round, or this
   * session). A cue from a page that is behind (it planned its next song before the engine moved on) must not bring
   * such a song back: on the owner's phone a backgrounded page re-sent one stale cue and Next replayed it three times.
   */
  fun alreadyPlayed(identity: String): Boolean {
    if (!once || replaying(identity)) return false
    if (identity in heard || identity in sessionPlayed || (firstRound && identity in peerHeard)) return true
    val i = indexOf(identity)
    return i >= 0 && blocked(items[i])
  }

  fun peekAfterEnd(): Int? = if (repeatsSong && index >= 0) index else trailForward()?.first ?: findNext(repeat == Repeat.ALL)?.first

  /** Read the existing deal without advancing history or drawing a fresh shuffle.
   * Keep the page's cue or explicit request first, even when outside this snapshot. */
  internal fun preloadAhead(limit: Int, cue: T? = null): List<T> {
    val now = current ?: return emptyList()
    if (limit <= 0) return emptyList()
    val seen = hashSetOf(identityOf(now))
    val ahead = ArrayList<T>(limit)
    fun add(item: T) {
      if (seen.add(identityOf(item))) ahead.add(item)
    }
    cue?.let(::add)
    if (shuffle) {
      // Use the same held / streamable / pending tiers as the car timeline.
      val timeline = roundTimeline(canFollow = { true }, cued = cue?.let(identityOf))
      for (i in timeline.drop(timeline.indexOf(index) + 1)) {
        if (ahead.size == limit) break
        if (!playedThisRound(i)) add(items[i])
      }
      return ahead
    }
    val start = order.indexOf(index) + 1
    val count = if (playsOnce || repeat == Repeat.ALL) order.size else order.size - start
    for (offset in 0 until count) {
      if (ahead.size == limit) break
      val i = order[(start + offset) % order.size]
      if (!once || !playedThisRound(i)) add(items[i])
    }
    return ahead
  }

  /** The listener pressed Next: always moves on, including under song repeat. */
  fun peekNextPressed(): Int? = trailForward()?.first ?: findNext(wrap = true, manual = true)?.first

  /** Only the standalone service owns a stalled automatic transition. It can
   * move on early if its actual successor is held. Never jump over an earlier
   * streamable row, wrap a stalled queue, or consume a user-selected repeat. */
  internal fun advancePastStall(
    waitedMs: Long, automatic: Boolean, playing: Boolean, pageLive: Boolean,
  ): Boolean {
    if (!automatic || !playing || pageLive || staged || repeat != Repeat.OFF || orderedDiscover || waitedMs < READY_SUCCESSOR_GRACE_MS) return false
    val next = peekAfterEnd() ?: return false
    if (next == index || (!isPlayable(items[next]) && waitedMs < FILE_WAIT_LIMIT_MS)) return false
    return advance(pressed = false) != null
  }

  /** PLAY-IN-ORDER-001: in order, a song that can stream takes its turn too; shuffle keeps to songs on the phone. */
  // Linked shuffle is a shared deal. Local file availability must never
  // reshuffle it differently on the phone, car and another account device.
  internal val orderedDiscover: Boolean get() = playsOnce && keepDiscoverOrder()

  private fun inOrderPlayable(i: Int): Boolean = isPlayable(items[i]) || (!shuffle && canStream(items[i]))

  /**
   * CAR-PREV-HISTORY-001: the song the listener actually heard before this one — its queue index and its trail
   * position, so a committed walk moves the listener's place and leaves what it passed in place. Entries for songs no
   * longer in the queue, or no longer playable, are passed over. A song the trail does not track (one resumed from a
   * save) falls back to the trail's end, as before.
   */
  private fun trailBack(): Pair<Int, Int>? {
    val cur = current?.let(identityOf)
    val from = if (trail.getOrNull(trailAt) == cur) trailAt else trail.size
    for (t in minOf(from, trail.size) - 1 downTo 0) {
      val id = trail[t]
      if (id == cur) continue
      val i = items.indices.firstOrNull { identityOf(items[it]) == id && inOrderPlayable(it) } ?: continue
      return i to t
    }
    return null
  }

  /**
   * FORWARD-HISTORY-001: the song a Next press returns to after a Back — the one the listener walked away from, one
   * step ahead in the trail. Nothing when the trail does not track the song playing, or when the listener is already
   * at its newest song (the round carries on instead). ARTIST-RUN-001: the step plays a song, so it obeys the same
   * four-in-a-row limit a Next press does — a fifth song by one artist gives way to another artist's song whenever
   * the round still holds one, exactly as [findNext] prefers.
   */
  private fun trailForward(): Pair<Int, Int>? {
    if (staged) return null
    val cur = current?.let(identityOf)
    if (trail.getOrNull(trailAt) != cur) return null
    val run = if (once) runArtist() else ""
    val sameArtist = { i: Int -> run.isNotEmpty() && artistKey(artistOf(items[i])) == run }
    // findNext's own open set, so "another artist can play" means here exactly what it means there.
    val open = if (run.isEmpty()) emptyList() else preferFresh(order.filter { isPlayable(items[it]) && !playedThisRound(it) })
    for (t in trailAt + 1 until trail.size) {
      val id = trail[t]
      if (id == cur) continue
      val i = items.indices.firstOrNull { identityOf(items[it]) == id && inOrderPlayable(it) } ?: continue
      if (sameArtist(i) && open.any { !sameArtist(it) }) continue
      return i to t
    }
    return null
  }

  /** The song that actually played before this one (CAR-PREV-HISTORY-001); with no trail, the previous in order. */
  fun peekPrevious(): Int? {
    trailBack()?.let { return it.first }
    val pos = order.indexOf(index)
    for (p in pos - 1 downTo 0) if (inOrderPlayable(order[p])) return order[p]
    return null
  }

  /** Commit what [peekAfterEnd] ([pressed] false) or [peekNextPressed] ([pressed] true) said. */
  fun advance(pressed: Boolean): Int? {
    if (!pressed && repeatsSong && index >= 0) { consumeRepeat(); return index }
    // FORWARD-HISTORY-001: the song the listener walked back from comes again, by a Next press and by the song playing
    // out alike, so what the car's Next does and what the engine blends into are the same song.
    trailForward()?.let { (i, at) ->
      if (i != index) {
        if (pressed && (repeat == Repeat.ONCE || repeat == Repeat.TWICE)) repeat = Repeat.OFF
        index = i
        played(i, at)
        version++
        heard += identityOf(items[i])
        return i
      }
    }
    val (i, wrapped) = findNext(wrap = pressed || repeat == Repeat.ALL, manual = pressed) ?: return null
    if (pressed && i != index && (repeat == Repeat.ONCE || repeat == Repeat.TWICE)) repeat = Repeat.OFF
    if (wrapped) commitRound(i)
    index = i
    played(i)
    version++
    // Tracked in order mode too, so switching shuffle on mid-list keeps those songs played.
    heard += identityOf(items[i])
    return i
  }

  /**
   * AA-NEXT-DRY-001 (owner, 2026-11-26: "after a while the skip/forward button stops working"): [advance] only takes
   * songs whose whole file is on the phone, so once every downloaded song of a shuffled round had played, Next did
   * nothing even with unheard songs (a queue top-up, mood or similar finds) still downloading. This makes the first
   * such song current instead: unheard this round under shuffle, ahead of the current one in order mode. Never a song
   * already played this round. Returns its index, or null when no song [canFetch] is left.
   */
  fun advanceFetchable(canFetch: (T) -> Boolean): Int? {
    if (items.isEmpty()) return null
    val ahead = if (shuffle) order.filter { it != index && !playedThisRound(it) }
      else order.indexOf(index).let { pos -> (pos + 1 until order.size).map { order[it] } }
    val candidates = if (!shuffle && playsOnce) ahead + order.take(order.indexOf(index).coerceAtLeast(0)) else ahead
    val open = candidates.filter { it in items.indices && (!playsOnce || !playedThisRound(it)) && canFetch(items[it]) }
      .let { if (shuffle) preferFresh(it) else it }
    val run = if (once) runArtist() else ""
    val i = open.firstOrNull { run.isEmpty() || artistKey(artistOf(items[it])) != run } ?: open.firstOrNull() ?: return null
    if (i != index && (repeat == Repeat.ONCE || repeat == Repeat.TWICE)) repeat = Repeat.OFF
    index = i
    played(i)
    version++
    heard += identityOf(items[i])
    return i
  }

  /**
   * CAR-X-001 (owner, 2026-11-24: "ensure the X button works on android auto"): take the song playing ([key]) out of the
   * queue and make another current: the one Next would play, else the first playable one after it in the list
   * (wrapping), never one [avoid] turns down nor, when the list plays once, one already heard. Returns the new index,
   * or null (nothing changed) when [key] is not the song playing or nothing can follow it.
   */
  fun leave(key: String, avoid: (T) -> Boolean = { false }, canFetch: (T) -> Boolean = { false }): Int? {
    val at = index
    if (at < 0 || keyOf(items[at]) != key) return null
    fun open(i: Int) = i != at && !avoid(items[i]) && !(once && playedThisRound(i))
    fun usable(i: Int) = open(i) && isPlayable(items[i])
    val after = (1 until items.size).map { (at + it) % items.size }.let { list ->
      if (shuffle) list.sortedBy { if (fresh(it)) 0 else 1 } else list
    }
    // With nothing held yet, a song that can still be fetched (it starts once its file is here), as a car pick does.
    val next = findNext(wrap = false)?.first?.takeIf(::usable)
      ?: after.firstOrNull(::usable)
      ?: after.firstOrNull { open(it) && canFetch(items[it]) }
      ?: return null
    val nextKey = keyOf(items[next])
    val rest = items.filterIndexed { i, _ -> i != at }
    set(rest, rest.indexOfFirst { keyOf(it) == nextKey })
    if (current?.let(keyOf) != nextKey) select(nextKey) else played(index)
    current?.let { heard += identityOf(it) }
    version++
    return index.takeIf { it >= 0 }
  }

  /**
   * WP7-APPEND-001: add songs the engine found itself (the car's Find similar, a discovery top-up). Each one goes to a
   * random slot whose neighbours are other artists, so a top-up never drops two songs by the same artist next to each
   * other; when every slot has that artist beside it, any slot will do. Nothing is placed in front of the song playing,
   * which carries on, and under the queue's own shuffle the new songs take spaced slots in this round's order too.
   */
  fun insertSpaced(extra: List<T>): Boolean {
    if (extra.isEmpty()) return false
    val keep = current?.let(keyOf)
    val list = items.toMutableList()
    val from = (index + 1).coerceAtLeast(0)
    for (e in extra) list.add(spacedSlot(list.map { artistKey(artistOf(it)) }, artistKey(artistOf(e)), from), e)
    val added = extra.mapTo(HashSet(), keyOf)
    set(list, list.indexOfFirst { keyOf(it) == keep }.coerceAtLeast(0))
    if (shuffle && !listOrdered) {
      // The round drew its order before these songs existed: space them inside it, after the song playing.
      val rest = order.filter { keyOf(items[it]) !in added }.toMutableList()
      val at = (rest.indexOf(index) + 1).coerceAtLeast(0)
      for (i in items.indices.filter { keyOf(items[it]) in added }) {
        rest.add(spacedSlot(rest.map { artistKey(artistOf(items[it])) }, artistKey(artistOf(items[i])), at), i)
      }
      order = rest
      nextRound = drawRound(avoidFirst = order.lastOrNull() ?: -1)
      version++
    }
    return true
  }

  /** A random slot of [artists] at [from] or later with [a] beside neither neighbour, else any slot from [from]. */
  private fun spacedSlot(artists: List<String>, a: String, from: Int): Int {
    val slots = (from.coerceIn(0, artists.size)..artists.size).toList()
    val open = slots.filter { artists.getOrNull(it - 1) != a && artists.getOrNull(it) != a }
    return open.ifEmpty { slots }.random(random)
  }

  /** Commit what [peekPrevious] said. */
  fun previous(): Int? {
    val back = trailBack()
    val i = back?.first ?: peekPrevious() ?: return null
    if (!shuffle) beginWalk(i)
    // FORWARD-HISTORY-001: the walk moves the listener's place in the trail and leaves the songs it passed in place,
    // so the next Next press returns to exactly the song they were on.
    if (i != index && (repeat == Repeat.ONCE || repeat == Repeat.TWICE)) repeat = Repeat.OFF
    index = i
    version++
    heard += identityOf(items[i])
    // ARTIST-RUN-001: Previous plays a song, so it counts towards the four-in-a-row limit like any other play.
    played(i, back?.second ?: -1)
    return i
  }

  /** The next playable index and whether reaching it crosses into the next round. */
  private fun findNext(wrap: Boolean, manual: Boolean = false): Pair<Int, Boolean>? {
    if (shuffle) {
      if (orderedDiscover) {
        order.firstOrNull { !playedThisRound(it) }?.let { return it to false }
        if (!wrap || repeat != Repeat.ALL) return null
      }
      // ARTIST-RUN-001 (owner, 2026-11-24): the now playing queue never plays one artist more than four times in a row
      // while another artist's song is left to play.
      val run = if (once) runArtist() else ""
      // SHUFFLE-STAY-001: songs already played this round wait, they are not taken out of the queue.
      val open = preferFresh(order.filter { isPlayable(items[it]) && !playedThisRound(it) })
      (open.firstOrNull { run.isEmpty() || artistKey(artistOf(items[it])) != run } ?: open.firstOrNull())?.let { return it to false }
      /**
       * QUEUE-PLAY-ALL-001 (owner, 2026-12-08): "all songs aren't being played in queue before running out songs and
       * needing to wait to find more songs". With no song on the phone left unplayed, a song that can stream takes its
       * turn instead of the round being called over, so the queue is only out of songs when it really is. The songs on
       * the phone are taken first (above), so this costs nothing while the downloads keep up — it replaces a stall.
       */
      val later = preferFresh(order.filter { !isPlayable(items[it]) && canStream(items[it]) && !playedThisRound(it) })
      (later.firstOrNull { run.isEmpty() || artistKey(artistOf(items[it])) != run } ?: later.firstOrNull())?.let { return it to false }
      if (!wrap) return null
      // SHUFFLE-STAY-001: automatic advance waits at an exhausted round. AA-SHUFFLE-NO-REPEAT-001 (owner, 2026-12-04:
      // "Ensure no songs repeat on android auto while shuffle is on"): an explicit Next does not open a new round
      // either. EnginePlayer.onQueueDry finds more songs (mood, taste map, listening) and advances to the first one.
      // Repeat all is an explicit choice to replay, so it may still open another round.
      if (once && repeat != Repeat.ALL) return null
      // Readiness and explicit selection can change which song really closes the round.
      val next = nextRound.filter { it != index && isPlayable(items[it]) && fresh(it) }.firstOrNull()
        ?: nextRound.firstOrNull { it != index && isPlayable(items[it]) }
        ?: nextRound.firstOrNull { isPlayable(items[it]) }
      return next?.let { it to true }
    }
    val pos = order.indexOf(index)
    if (playsOnce) {
      // In a linked ordered queue a missing source is a repairable slot.
      // Readiness affects how we open the song, never which song is next.
      for (offset in 1..order.size) {
        val i = order[(pos + offset) % order.size]
        if (!playedThisRound(i) && (orderedDiscover || inOrderPlayable(i))) return i to false
      }
      return null
    }
    for (p in pos + 1 until order.size) if (inOrderPlayable(order[p])) return order[p] to false
    if (!wrap) return null
    for (i in nextRound) if (inOrderPlayable(i)) return i to true
    return null
  }

  private fun commitRound(first: Int) {
    order = if (shuffle) listOf(first) + nextRound.filter { it != first } else nextRound
    heard.clear()
    // SHUFFLE-STAY-001: the page's heard marks counted for the first round; the next one is over the whole queue.
    firstRound = false
    nextRound = drawRound(avoidFirst = order.lastOrNull() ?: -1)
  }

  private fun startRound() {
    heard.clear()
    firstRound = true
    rebuildOrder()
  }

  /** Recompute the play order for the current mode without forgetting this round's heard songs. */
  private fun rebuildOrder() {
    version++
    val all = items.indices.toList()
    order = when {
      // WP7-ORDER-001: in order mode, and in the page's own now playing queue, the list is the play order.
      !shuffle || listOrdered -> all
      index >= 0 -> listOf(index) + all.filter { it != index }.shuffled(random)
      else -> all.shuffled(random)
    }
    if (!staged) current?.let { heard += identityOf(it) }
    nextRound = drawRound(avoidFirst = order.lastOrNull() ?: -1)
  }

  /** Same list when at least half of the smaller list is shared (edits keep it, a new playlist does not). */
  private fun sameList(old: List<T>, new: List<T>): Boolean {
    val a = old.mapTo(HashSet(), identityOf)
    val b = new.mapTo(HashSet(), identityOf)
    val shared = b.count { it in a }
    return shared * 2 >= minOf(a.size, b.size)
  }

  private fun drawRound(avoidFirst: Int): List<Int> {
    val all = items.indices.toList()
    if (!shuffle) return all
    // WP7-ORDER-001: the page's queue keeps its own order; a saved list is drawn here.
    val r = (if (listOrdered) all else all.shuffled(random)).toMutableList()
    if (r.size > 1 && r.first() == avoidFirst) r.add(r.removeAt(0))
    return r
  }

  companion object {
    internal const val READY_SUCCESSOR_GRACE_MS = 1_500L
    internal const val FILE_WAIT_LIMIT_MS = 120_000L
    /** ARTIST-RUN-001: no more songs than this in a row by one artist (the now playing queue's shuffle). */
    const val MAX_ARTIST_RUN = 4

    /** CAR-PREV-HISTORY-001: how many plays Back can walk through; beyond this the oldest are let go. */
    const val TRAIL_MAX = 500

    // WP7-ARTIST-KEY-001: identity.ts:28's ARTIST_SPLIT and fold(), so the car names the first artist of a credit
    // exactly as the page does. web/src/engine/golden/artist-credits.json is the golden file both sides read
    // (ArtistCreditsGoldenTest here, artist-credits.golden.test.ts on the web side).
    private val SPLIT = Regex(
      "\\s*(?:,|&|\\band\\b|\\bx\\b|\\bfeat\\.?|\\bft\\.?|\\bfeaturing\\b|\\bwith\\b|\\bvs\\.?|/|;)\\s*",
      RegexOption.IGNORE_CASE,
    )
    private val MARKS = Regex("\\p{M}+")
    private val PUNCT = Regex("[^\\p{L}\\p{N}_\\s]")
    private val SPACES = Regex("\\s+")

    /** identity.ts's fold(): lower case, no accents, letters and digits only, single spaces. */
    private fun fold(text: String): String {
      var t = MARKS.replace(Normalizer.normalize(text, Normalizer.Form.NFKD), "").lowercase()
      t = t.replace("&", " and ").replace('\u2019', '\'')
      t = PUNCT.replace(t, " ").replace("_", " ")
      return SPACES.replace(t, " ").trim()
    }

    /** The first-named artist of a credit, as one key however it is spelt ("SLAYR feat. X" and "Slayr" match). */
    fun artistKey(credit: String): String =
      credit.split(SPLIT).firstNotNullOfOrNull { fold(it).takeIf(String::isNotEmpty) } ?: ""
  }
}
