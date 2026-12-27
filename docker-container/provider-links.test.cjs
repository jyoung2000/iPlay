'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {chromium,devices}=require('playwright');
const path=require('node:path');
const {fixture}=require('./linked-audio.test.cjs');

// Exercise the tablet grid and CSP with local metadata and inert player documents.
test('a single tap opens the chosen provider from a focused tablet search field',{
  skip:process.env.JPLAY_UI_CHECK!=='1',timeout:35000
},async t=>{
  const base=await fixture(t,path.resolve(__dirname,'../discovery-demo/web/dist'));
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage({...devices['iPad Pro 11'],viewport:{width:834,height:1194}});
  page.setDefaultTimeout(7000);
  const id='A123456789012345678901',sc='https://soundcloud.com/artist/fixture';
  const track={id:7,kind:'track',title:'Downstream',duration:149000,user:{username:'River'},permalink_url:sc,policy:'ALLOW'};
  const frames=[];
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==base){
      if(req.resourceType()!=='document'||!['open.spotify.com','w.soundcloud.com'].includes(url.hostname))return route.abort();
      frames.push(url.hostname);
      return route.fulfill({contentType:'text/html',body:'<p>Fixture player</p>'});
    }
    if(url.pathname!=='/hub/request')return route.continue();
    const body=req.postDataJSON();
    if(body.probe)return route.fulfill({json:{status:204,headers:{},body:'',wire:0,metered:false}});
    const target=new URL(body.url);
    const data=target.hostname==='soundcloud.com'?'client_id:"'+'a'.repeat(32)+'"':
      target.hostname==='open.spotify.com'?{title:'Downstream'}:
      target.pathname==='/resolve'?track:target.pathname==='/search/tracks'?{collection:[track]}:{data:[]};
    const encoded=Buffer.from(typeof data==='string'?data:JSON.stringify(data)).toString('base64');
    return route.fulfill({json:{status:200,headers:{},body:encoded,metered:false}});
  });
  await page.goto(base,{waitUntil:'domcontentloaded'});
  const q=page.locator('#q');
  for(const [input,name,href,host] of [
    ['spotify:track:'+id,'Spotify','https://open.spotify.com/track/'+id,'open.spotify.com'],
    ['m.soundcloud.com/artist/fixture','SoundCloud',sc,'w.soundcloud.com']
  ]){
    await q.fill(input);
    await q.press('Enter');
    const link=page.locator('.choice .openlink').filter({hasText:name}).first();
    await link.waitFor();
    assert.equal(await link.getAttribute('href'),href);
    assert.ok(!frames.includes(host));
    const button=page.getByRole('button',{name:'Show '+name+' player'});
    const pageTop=locator=>locator.evaluate(el=>el.getBoundingClientRect().top+window.scrollY);
    const focused=await pageTop(button);
    await button.tap();
    const close=page.getByRole('button',{name:'Close '+name+' player'});
    await page.frameLocator('iframe[title="'+name+' player"]').getByText('Fixture player').waitFor();
    assert.ok(frames.includes(host));
    assert.ok(Math.abs(focused-await pageTop(close))<2,'blurring search must not move the player control');
    await close.tap();
  }
});
