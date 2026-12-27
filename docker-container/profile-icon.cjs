'use strict';
const {crc32,deflateSync}=require('node:zlib');

// Only fixed-size RGBA pixels cross the upload boundary. No paths, image
// metadata, remote URLs or arbitrary file formats are stored or served.
const side=96;
const {execFile}=require('node:child_process');
// Keep the input boundary identical for both formats. Only encode validated
// RGBA locally. A client cannot pass a filename, URL, metadata or codec options.
function jpeg(value){
  if(typeof value!=='string'||value.length!==49157||!/^jpeg:[A-Za-z0-9+/]+$/.test(value))return null;
  const pixels=Buffer.from(value.slice(5),'base64');
  if(pixels.length!==side*side*4)return null;
  return new Promise((resolve,reject)=>{
    const child=execFile('ffmpeg',['-v','error','-nostdin','-f','rawvideo','-pix_fmt','rgba',
      '-s','96x96','-i','pipe:0','-frames:v','1','-threads','1','-c:v','mjpeg','-q:v','2',
      '-pix_fmt','yuvj444p','-f','image2pipe','pipe:1'],
      {windowsHide:true,encoding:'buffer',timeout:5000,maxBuffer:38000},(error,data)=>{
        if(error||data.length<4||data.readUInt16BE(0)!==0xffd8||data.readUInt16BE(data.length-2)!==0xffd9)
          return reject(Error('Could not encode the JPEG icon.'));
        resolve(data);
      });
    child.stdin.on('error',()=>{}).end(pixels);
  });
}
const imageType=data=>data[0]===255 && data[1]===216?'image/jpeg':'image/png';
function syncPhoto(data){
  if(!data)return {};
  return {[imageType(data)==='image/jpeg'?'jpeg':'png']:Buffer.from(data).toString('base64')};
}
const presets=new Set(['headphones','vinyl','note','bolt','star','wave']);
function chunk(type,payload){
  const data=Buffer.concat([Buffer.from(type),payload]);
  const out=Buffer.alloc(data.length+8);
  out.writeUInt32BE(payload.length);
  data.copy(out,4);
  out.writeUInt32BE(crc32(data),out.length-4);
  return out;
}
function thumbnail(value){
  if(typeof value!=='string'||value.length!==side*side*4/3*4+7||!value.startsWith('pixels:'))return null;
  const rgba=Buffer.from(value.slice(7),'base64');
  if(rgba.length!==side*side*4)return null;
  const header=Buffer.alloc(13);
  header.writeUInt32BE(side);header.writeUInt32BE(side,4);
  header[8]=8;header[9]=6;
  const stride=side*4,rows=Buffer.alloc((stride+1)*side);
  for(let y=0;y<side;y++)rgba.copy(rows,y*(stride+1)+1,y*stride,(y+1)*stride);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),
    chunk('IDAT',deflateSync(rows,{level:3})),chunk('IEND',Buffer.alloc(0))]);
}
module.exports={presets,thumbnail,jpeg,imageType,syncPhoto};
