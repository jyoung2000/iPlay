'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {chromium}=require('playwright');

const base='http://127.0.0.1:14546';
const station={stationuuid:'6714a0a9-5d18-4ebe-bd00-dc86d375c944',name:'Lake Jazz',
  url:'https://station.example.test/jazz',tags:'jazz',countrycode:'US',state:'Illinois',
  language:'english',geo_lat:41.88,geo_long:-87.63};
const other={...station,stationuuid:'07dc18d3-8d4b-4bac-8725-6678b59531fe',name:'Lake Rock',
  tags:'rock',url:'https://station.example.test/rock'};

function directory(url){
  const {pathname,hostname,searchParams:q}=new URL(url);
  if(pathname==='/json/stations/search')return [station,other].filter(s=>!q.has('tag')||q.get('tag')===s.tags);
  if(pathname==='/json/countrycodes')return [{name:'United States',iso_3166_1:'US',stationcount:2}];
  if(hostname==='nominatim.openstreetmap.org')return [{lat:'41.88',lon:'-87.63',
    address:{city:'Chicago',state:'Illinois',country_code:'us'}}];
  if(hostname==='api.iheart.com')return {hits:[]};
  return {};
}

test('Docker Radio browses, filters and remembers stars locally and across linked browsers',
  {skip:process.env.JPLAY_SMOKE!=='1',timeout:60000},async t=>{
  // Refuse to make even a disposable account against a regular library.
  const [name]=execFileSync('docker',['ps','--format','{{.Names}} {{.Ports}}'],{encoding:'utf8'})
    .split(/\r?\n/).find(row=>/^jplay-check-\d+ .*127\.0\.0\.1:14546->4546\/tcp/.test(row))?.split(' ')||[];
  assert.ok(name,'temporary loopback test container required');
  assert.ok(JSON.parse(execFileSync('docker',['inspect','--format','{{json .HostConfig.Tmpfs}}',name]))['/data']);
  assert.equal(execFileSync('docker',['port',name,'4546/tcp']).toString().trim(),'127.0.0.1:14546');
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const credentials={name:'Radio '+randomUUID().slice(0,10),password:randomUUID()};
  const playback=[];
  let lookups=0;
  async function open(action){
    const context=await browser.newContext({serviceWorkers:'block',acceptDownloads:false});
    if(action){
      await context.request.get(base);
      const r=await context.request.post(base+'/hub/account',{
        headers:{origin:base,'X-jPlay':'guest'},data:{action,...credentials}});
      assert.equal(r.status(),200);
    }
    const page=await context.newPage();
    page.setDefaultTimeout(8000);
    await context.route('**/*',route=>{
      const request=route.request(),u=new URL(request.url());
      if(u.origin!==base||request.resourceType()==='media')return route.abort();
      if(u.pathname==='/hub/radio'){
        const p=request.postDataJSON();
        if(p.op==='request'){
          if(new URL(p.url).pathname==='/json/stations/search')lookups++;
          return route.fulfill({json:{text:JSON.stringify(directory(p.url))}});
        }
        if(p.op==='metadata')return route.fulfill({json:{state:'unavailable',title:null,checkedAt:Date.now()}});
        if(p.op==='start'||p.op==='pull')playback.push(p.op);
        return route.fulfill({json:{error:'No player in directory test'}});
      }
      // No discovery jobs, provider traffic or music downloads in this fixture.
      if(/^\/hub\/(request|discovery|youtube-public|preload|mp3|queue-zip|saved-cache)(\/|$)/.test(u.pathname)||
        (u.pathname==='/hub/downloads'&&request.postDataJSON()?.op==='start'))return route.abort();
      return route.continue();
    });
    await page.goto(base,{waitUntil:'domcontentloaded'});
    if(action)await page.waitForFunction(()=>window.AirwaveNative?.account);
    return page;
  }
  const button=(p,name)=>p.getByRole('button',{name,exact:true}).first();
  const star=p=>button(p,'Star station Lake Jazz');
  const radio=async p=>{
    await button(p,'Radio').click();
    await star(p).waitFor();
  };
  const choose=async(p,filter,value)=>{
    await button(p,filter+' filter').click();
    await p.getByRole('option',{name:value,exact:true}).click();
  };
  async function save(p){
    await radio(p);
    await button(p,'Star station Lake Rock').waitFor();
    await choose(p,'Genre','Jazz');
    await button(p,'Star station Lake Rock').waitFor({state:'detached'});
    await choose(p,'Language','English');
    await button(p,'Location filter').click();
    await p.getByLabel('Add a place').fill('Chicago');
    await button(p,'Save place').click();
    await p.getByRole('checkbox',{name:'Chicago, Illinois'}).waitFor();
    await button(p,'Location filter').click();
    await star(p).click();
    await button(p,'Starred stations (1)').waitFor();
  }
  async function restored(p,expected){
    await radio(p);
    for(const [filter,value] of [['Genre','Jazz'],['Language','English'],['Location','Chicago']]){
      const control=button(p,filter+' filter');
      await control.filter({hasText:value}).waitFor();
    }
    await p.locator(`.radio-station__star[aria-label="Star station Lake Jazz"][aria-pressed="${expected}"]`).waitFor();
    await button(p,expected?'Starred stations (1)':'Starred stations (0)').click();
    if(expected)await star(p).waitFor();
    else await star(p).waitFor({state:'detached'});
  }
  const guest=await open();
  await save(guest);
  await guest.reload({waitUntil:'domcontentloaded'});
  await restored(guest,true);
  await star(guest).click();
  await button(guest,'Starred stations (0)').waitFor();
  await guest.reload({waitUntil:'domcontentloaded'});
  await restored(guest,false);
  await guest.context().close();

  // The contexts use independent cookies and localStorage. Only the
  // normal jPlay account and library exchange can carry station preferences.
  const first=await open('register');
  const sync=(p,added,edit)=>Promise.all([p.waitForResponse(r=>{
    if(r.url()!==base+'/hub/sync'||!r.ok())return false;
    const radio=r.request().postDataJSON()?.radio;
    return !!(added?radio?.stations?.some(s=>s.id===station.stationuuid):radio?.removedStations?.includes(station.stationuuid));
  }),edit()]);
  await sync(first,true,()=>save(first));
  await first.context().close();
  const second=await open('login');
  await restored(second,true);
  await sync(second,false,()=>star(second).click());
  await second.context().close();
  const third=await open('login');
  await restored(third,false);
  assert.ok(lookups>0);
  assert.deepEqual(playback,[]);
});
