const {State}=require('./state.cjs');
const state=new State('/data');
if(process.argv[2]==='revoke-all'){
  state.db.exec("DELETE FROM devices; DELETE FROM codes; DELETE FROM meta WHERE id='sync'");
  console.log('Devices disconnected. Music retained.');
}else console.log('One-time device code (5 minutes):',state.code());
state.db.close();
