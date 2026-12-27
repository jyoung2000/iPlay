// A password session starts with a separate database and key space. Code
// pairing retains its existing local-library merge behavior.
export const accountScope = typeof window === 'undefined' ? '' : window.AirwaveNative?.libraryScope?.() ?? '';

export function accountStorage(storage: Storage, library: string): Storage {
  const prefix = 'jplay.profile.' + library + '.';
  const scoped = (key: string) => key === 'airwave.volume' ? key : prefix + key;
  const keys = () => Array.from({length:storage.length},(_,i)=>storage.key(i))
    .filter((k): k is string=>!!k?.startsWith(prefix)).map(k=>k.slice(prefix.length));
  return {
    get length(){return keys().length},
    key:i=>keys()[i]??null,
    getItem:key=>storage.getItem(scoped(key)),
    setItem:(key,value)=>storage.setItem(scoped(key),value),
    removeItem:key=>storage.removeItem(scoped(key)),
    clear(){for(const key of keys())storage.removeItem(scoped(key))},
  };
}
if (accountScope) {
  Object.defineProperty(window,'localStorage',{value:accountStorage(window.localStorage,accountScope)});
}
