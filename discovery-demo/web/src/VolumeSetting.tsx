import { useSyncExternalStore } from 'react';
import { Glyph } from '@now-playing/aqua-ui/icons';
import { volumeStore } from './volume-store';
import { speakerQuietStore } from './speaker-quiet-store';
import { speakerSilentStore } from './speaker-silent-store';
import { engineAvailable } from './engine/native-engine';
import './volume-setting.css';

/**
 * VOLUME-SETTINGS-001 (owner, 2026-11-22): "move the volume control for the app to the top of settings instead of in the
 * player control". The app's volume: a slider always on show at the top of Settings, the level beside it and a mute
 * button. It runs to 200% where the player can boost (VOLUME-BOOST-001): a tick marks the normal maximum and the fill
 * turns amber past it.
 *
 * SPEAKER-QUIET-002 (owner, 2026-12-08): "Add a toggle button for the 95% volume reduction when playing from speakers".
 * Under the slider, the switch for SPEAKER-QUIET-001. Drawn only in the Android app: its native engine is the only
 * place the reduction happens, so on Windows or in a browser a switch would do nothing.
 */
export function VolumeSetting() {
  const level = useSyncExternalStore(volumeStore.subscribe, volumeStore.level);
  const muted = useSyncExternalStore(volumeStore.subscribe, volumeStore.muted);
  const max = useSyncExternalStore(volumeStore.subscribe, volumeStore.max);
  const blocked = useSyncExternalStore(volumeStore.subscribe, volumeStore.blocked);
  const speakerQuiet = useSyncExternalStore(speakerQuietStore.subscribe, speakerQuietStore.on);
  const speakerSilent = useSyncExternalStore(speakerSilentStore.subscribe, speakerSilentStore.on);
  const phone = engineAvailable();
  const top = Math.round(max * 100);
  const pct = muted ? 0 : Math.min(top, Math.round(level * 100));
  const boosted = pct > 100;
  const silent = muted || pct === 0;
  const off = blocked !== '';
  return (
    <section className={`discovery-settings volset${boosted ? ' is-boosted' : ''}`} aria-labelledby="volume-h">
      <h3 id="volume-h">Volume</h3>
      <div className="discovery-settings__heading">
        <label htmlFor="app-volume">App volume</label>
        <div className="volume-actions">
          <output id="app-volume-output" htmlFor="app-volume" className="volset__n">{pct}%</output>
          <button className="volume-reset" type="button" aria-label="Reset volume to 100%" title="Reset volume to 100%"
            disabled={off || (!muted && level === 1)} onClick={() => volumeStore.set(1)}>Reset</button>
        </div>
      </div>
      <div className="volset__row">
        <button className="iconbtn volset__mute" type="button" onClick={() => volumeStore.toggleMute()} disabled={off} aria-pressed={muted}
          aria-label={silent ? 'Unmute' : 'Mute'} title={silent ? 'Unmute' : 'Mute'}>
          <Glyph name={silent ? 'mute' : pct < 50 ? 'volume-low' : 'volume-high'} size={18} />
        </button>
        <div className="dial discovery-settings__range volset__dial" style={top > 100 ? { ['--at' as string]: `${(100 / top) * 100}%` } : undefined}>
          <input id="app-volume" type="range" min={0} max={top} step={1} value={pct} disabled={off}
            aria-label="Volume" aria-describedby="app-volume-help"
            aria-valuetext={boosted ? `${pct}%, boosted past normal volume` : `${pct}%`}
            style={{ ['--pct' as string]: `${Math.round((pct / top) * 1000) / 10}%` }}
            onChange={(e) => volumeStore.set(Number(e.target.value) / 100)} />
          {top > 100 && <span className="volset__mark" aria-hidden="true" title="Normal maximum" />}
        </div>
      </div>
      <p className="note" id="app-volume-help">
        {off ? blocked : top > 100
          ? '100% is normal volume. Slide past the mark to boost quieter tracks up to 200%.'
          : 'How loud jPlay plays, for songs and radio. Your phone or computer volume still applies on top.'}
      </p>
      {phone && (
        <>
          <label className="chk discovery-settings__toggle volset__quiet">
            <input
              type="checkbox"
              checked={speakerQuiet}
              aria-describedby="speaker-quiet-help"
              onChange={(e) => speakerQuietStore.set(e.target.checked)}
            />
            <span className="box" aria-hidden="true" />
            <span>Quieter on the phone&rsquo;s own speaker</span>
          </label>
          <p className="note" id="speaker-quiet-help">
            When nothing is plugged in or connected, the phone&rsquo;s own speaker plays 95% quieter. Headphones,
            USB-C audio, Bluetooth and Android Auto always play at the volume above. Turn off to play the
            phone&rsquo;s speaker at that volume too.
          </p>
          {/*
            SPEAKER-SILENT-001 (owner, 2026-12-08): "give a check box to have the app play music at 0% volume when
            on speakers and not connected to headphones, USB c audio, bluetooth audio, or Android auto". Off by
            default, and it wins over the 95% switch above.
          */}
          <label className="chk discovery-settings__toggle volset__silent">
            <input
              type="checkbox"
              checked={speakerSilent}
              aria-describedby="speaker-silent-help"
              onChange={(e) => speakerSilentStore.set(e.target.checked)}
            />
            <span className="box" aria-hidden="true" />
            <span>Silent on the phone&rsquo;s own speaker</span>
          </label>
          <p className="note" id="speaker-silent-help">
            Plays nothing at all out of the phone&rsquo;s own speaker. Headphones, USB-C audio, Bluetooth and Android
            Auto still play at the volume above. With this on, the 95% setting above does not apply.
          </p>
        </>
      )}
    </section>
  );
}
