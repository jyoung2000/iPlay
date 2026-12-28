'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { chromium, webkit, devices } = require('playwright');

// Long enough to observe playback and skip without a provider, account or real music.
function fixture(name) {
  const buffer = Buffer.alloc(44 + 16000 * 12);
  buffer.write('RIFF'); buffer.writeUInt32LE(buffer.length - 8, 4);
  buffer.write('WAVEfmt ', 8); buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20); buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(8000, 24); buffer.writeUInt32LE(16000, 28);
  buffer.writeUInt16LE(2, 32); buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36); buffer.writeUInt32LE(buffer.length - 44, 40);
  return { name: 'Fixture - ' + name + '.wav', mimeType: 'audio/wav', buffer };
}

async function checkMusic(page) {
  page.setDefaultTimeout(12000);
  const music = () => page.getByRole('button', {name:'My Music', exact:true}).first().click();
  const rows = page.locator('.saved-library .track');
  const select = files => page.getByLabel('Local audio files',{exact:true}).setInputFiles(files);
  await music();
  await select([fixture('One'), fixture('Two')]);
  await page.getByText('Added 2 songs to My Music.', {exact:true}).waitFor();
  assert.equal(await rows.count(), 2);
  await select([fixture('One'), fixture('Three')]);
  await page.getByText('Added 1 song to My Music.', {exact:true}).waitFor();
  assert.equal(await rows.count(), 3);
  await page.reload({waitUntil:'domcontentloaded'});
  await music();
  await page.locator('.lists__tab').filter({hasText:'My Music'}).first().click();
  await rows.nth(2).waitFor();
  assert.equal(await rows.count(), 3);
  for (const [i,name] of ['One','Two','Three'].entries()) assert.ok((await rows.nth(i).innerText()).includes(name));
  await rows.first().locator('.playbtn').first().click();
  const playing = previous => page.waitForFunction(old => [...document.querySelectorAll('audio')].find(a =>
    a.currentSrc.startsWith('blob:') && a.currentSrc !== old && !a.paused && a.currentTime > 0.1 && a.duration > 11)?.currentSrc, previous);
  const first = await (await playing('')).jsonValue();
  await rows.nth(1).locator('.playbtn').first().click();
  await page.locator('.np').filter({hasText:'Two'}).first().waitFor();
  await playing(first);
  await page.getByRole('button',{name:'Remove Three from My Music',exact:true}).click();
  await rows.nth(2).waitFor({state:'detached'});
  assert.equal(await rows.count(), 2);
}

// WebKit needs a build with audio decoders. The stock Windows port cannot decode even a WAV control.
for (const profile of ['desktop', 'iPhone 13', 'iPad Pro 11']) test('My Music imports, reopens and plays files on ' + profile, {
  skip:(profile === 'desktop' ? process.env.JPLAY_SMOKE : process.env.JPLAY_SAFARI_SMOKE) !== '1', timeout:65000,
}, async t => {
  const name='jplay-check-170';
  assert.ok(JSON.parse(execFileSync('docker',['inspect','--format','{{json .HostConfig.Tmpfs}}',name]))['/data']);
  assert.equal(execFileSync('docker',['port',name,'4546/tcp']).toString().trim(),'127.0.0.1:14546');
  const browser = await (profile === 'desktop' ? chromium : webkit).launch({headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage(profile === 'desktop' ? {} : devices[profile]);
  await page.goto('http://127.0.0.1:14546/',{waitUntil:'domcontentloaded'});
  await checkMusic(page);
});
