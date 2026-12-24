import './apple-download.css';

export type Mp3Result = 'sent' | 'shared' | 'cancelled';

// A slow conversion can outlive Safari's transient user activation. Present
// the finished file as a real link, with the system share sheet as a second
// route to Files. Neither action navigates jPlay away from the active queue.
export function saveAppleMp3(file:File, href:string): Promise<Mp3Result> {
  return new Promise(resolve=>{
    const sheet = document.createElement('dialog');
    sheet.className = 'mp3-sheet';
    sheet.setAttribute('aria-label','Save MP3');
    const heading = document.createElement('h2');
    heading.textContent = 'Your MP3 is ready';
    const name = document.createElement('p');
    name.textContent = file.name;
    const note = document.createElement('p');
    note.setAttribute('role','status');
    const save = document.createElement('a');
    save.href = href;
    save.download = file.name;
    save.textContent = 'Download MP3';
    save.target = '_blank';
    save.rel = 'noopener noreferrer';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.textContent = 'Cancel';
    let result:Mp3Result = 'cancelled';
    function finish(outcome:Mp3Result) {
      result = outcome;
      sheet.close();
    }
    sheet.onclose = () => {
      sheet.remove();
      resolve(result);
    };
    cancel.onclick = () => finish('cancelled');
    // Leave the link in the document for the browser's default click action.
    save.onclick = () => { window.setTimeout(()=>finish('sent'),0); };
    sheet.append(heading,name,save);
    const payload = {files:[file]};
    let canShare = false;
    try { canShare = window.isSecureContext && !!navigator.canShare?.(payload); }
    catch { /* The normal download link remains available. */ }
    if (canShare && navigator.share) {
      const share = document.createElement('button');
      share.type = 'button';
      share.textContent = 'Share or save to Files';
      share.onclick = async () => {
        share.disabled = true;
        note.textContent = '';
        try {
          await navigator.share(payload);
          if (sheet.open) finish('shared');
        } catch (error) {
          if ((error as Error)?.name !== 'AbortError') note.textContent = 'Sharing is unavailable. Tap Download MP3 instead.';
        } finally { share.disabled = false; }
      };
      sheet.append(share);
    }
    sheet.append(note,cancel);
    document.body.append(sheet);
    sheet.showModal();
  });
}
