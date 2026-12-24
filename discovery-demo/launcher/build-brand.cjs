// Compile the same CSS-rendered note used in the app into the platform icon sizes.
// The original glyph and the Android system-tinted monochrome mask stay unchanged.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const file = name => path.resolve(__dirname, name);

function ico(images) {
  const header = Buffer.alloc(6 + images.length * 16);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({size, png}, index) => {
    const start = 6 + index * 16;
    header[start] = header[start + 1] = size % 256;
    header.writeUInt16LE(1, start + 4);
    header.writeUInt16LE(32, start + 6);
    header.writeUInt32LE(png.length, start + 8);
    header.writeUInt32LE(offset, start + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...images.map(i => i.png)]);
}

async function build() {
  const browser = await chromium.launch({executablePath:chromium.executablePath()});
  try {
    const page = await browser.newPage({viewport:{width:512,height:512}});
    const brand = file('../web/public/brand');
    const glyph = fs.readFileSync(path.join(brand,'jplay-mark.png')).toString('base64');
    const css = fs.readFileSync(file('../web/src/styles.css'),'utf8');
    const rules = css.slice(css.indexOf('.brandlogo {'),css.indexOf('.brandlogo__mark::after,'))
      .replaceAll('/brand/jplay-mark.png','data:image/png;base64,'+glyph);
    await page.setContent('<style>'+rules+`
      body {margin:0}
      #icon {display:grid;place-items:center;width:100%;height:100%}
      .tile {background:white;border-radius:21%;box-shadow:inset 0 0 0 1.5vmin #d9d9d9}
      .brandlogo__mark {display:block;height:49%}
      .tile .brandlogo__mark {height:68%}
      </style><div id="icon" class="tile"><span class="brandlogo__mark"></span></div>`);
    await page.evaluate(async url => {
      const img = new Image();
      img.src = url;
      await img.decode();
    },'data:image/png;base64,'+glyph);
    const render = async size => {
      await page.setViewportSize({width:size,height:size});
      return page.screenshot({omitBackground:true});
    };
    const images = [];
    for (const size of [16,24,32,48,64,128,192,256]) {
      const png = await render(size);
      images.push({size,png});
      if (size === 256) fs.writeFileSync(file('jplay.png'),png);
      if (size === 192) fs.writeFileSync(path.join(brand,'icon-192.png'),png);
      if (size === 64) fs.writeFileSync(path.join(brand,'favicon-64.png'),png);
    }
    fs.writeFileSync(file('jplay.ico'),ico(images));
    await page.locator('#icon').evaluate(el => el.className='');
    for (const [dpi,size] of Object.entries({mdpi:108,hdpi:162,xhdpi:216,xxhdpi:324,xxxhdpi:432})) {
      fs.writeFileSync(file('../android/app/src/main/res/drawable-'+dpi+'/ic_launcher_fg_jplay.png'),await render(size));
    }
  } finally { await browser.close(); }
}
build().catch(error => {console.error(error);process.exitCode=1;});
