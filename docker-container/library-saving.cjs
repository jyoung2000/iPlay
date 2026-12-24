'use strict';

// Sync codes and browser sessions can rotate. This grant belongs only to the
// authenticated library and never confers an administrator role.
const setting=id=>'allow_saved.library.'+id;
function canSaveLibrary(db,id){
  return !!id && db.prepare('SELECT value FROM meta WHERE id=?').get(setting(id))?.value==='on';
}
function setLibrarySaving(db,id,enabled){
  if(typeof id!=='string'||typeof enabled!=='boolean'||
      !db.prepare('SELECT 1 FROM accounts WHERE id=?').get(id)){
    throw Object.assign(Error('Invalid library setting'),{code:400});
  }
  if(enabled)db.prepare('INSERT OR REPLACE INTO meta(id,value) VALUES(?,?)').run(setting(id),'on');
  else db.prepare('DELETE FROM meta WHERE id=?').run(setting(id));
}
module.exports={canSaveLibrary,setLibrarySaving};
