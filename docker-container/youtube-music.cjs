'use strict';

// Pages are fetched only on an explicit user request. Keep metadata needed
// to recognize a recording, never descriptions, account IDs or playback URLs.
const text=(v,n)=>typeof v==='string'?v.replace(/[\x00-\x1f\x7f]/g,' ').trim().slice(0,n):'';
const playlistId=id=>typeof id==='string'&&/^[\w-]{2,128}$/.test(id);
const videoId=id=>typeof id==='string'&&/^[\w-]{11}$/.test(id);
const cursor=s=>typeof s==='string'&&/^[\w+/=-]{1,1024}$/.test(s);
const rows=data=>{
  if(!Array.isArray(data?.items))throw Error('Invalid YouTube metadata');
  return data.items.slice(0,50);
};
const following=data=>{
  if(data.nextPageToken==null||data.nextPageToken==='')return {};
  if(!cursor(data.nextPageToken))throw Error('Invalid continuation');
  return {nextPage:data.nextPageToken};
};
const details={part:'snippet,contentDetails',
  fields:'nextPageToken,items(id,snippet(title,channelTitle,categoryId,liveBroadcastContent),contentDetails(duration))'};
const playlistFields={part:'snippet,contentDetails',fields:'nextPageToken,items(id,snippet(title),contentDetails(itemCount))'};
function playlist(list){
  const name=text(list?.snippet?.title,180),count=list?.contentDetails?.itemCount;
  if(playlistId(list?.id)&&name)return {id:list.id,name,count:Number.isSafeInteger(count)&&count>=0?count:0};
}

function song(row,musicOnly){
  const s=row?.snippet;
  if(!videoId(row?.id)||(musicOnly&&s?.categoryId!=='10')||
    (s?.liveBroadcastContent&&s.liveBroadcastContent!=='none'))return;
  const title=text(s?.title,240),artist=text(s?.channelTitle,120).replace(/ - Topic$/i,'').trim();
  if(!title||!artist||/^\[?(deleted|private) video\]?$/i.test(title))return;
  const m=/^PT(?:(\d{1,2})H)?(?:(\d{1,2})M)?(?:(\d{1,2})S)?$/.exec(row.contentDetails?.duration);
  const duration=m&&((Number(m[1])||0)*3600+(Number(m[2])||0)*60+(Number(m[3])||0));
  return {id:row.id,title,artist,...(duration&&duration<=86400?{duration}:{})};
}

async function readMusicPage({action,pageToken,playlistId:list},get){
  if(pageToken!==undefined&&!cursor(pageToken))throw Error('Invalid page');
  const page={maxResults:50,...(pageToken?{pageToken}:{})};
  if(action==='library'){
    // mine=true lists playlists owned by the chosen channel. Playlists
    // saved from another channel can be supplied by ID in the items action.
    const [channels,lists]=await Promise.all([
      get('channels',{part:'snippet',mine:true,maxResults:1,fields:'items(snippet(title,customUrl))'}),
      get('playlists',{...playlistFields,mine:true,...page}),
    ]);
    const channel=text(rows(channels)[0]?.snippet?.title,150);
    const handle=text(rows(channels)[0]?.snippet?.customUrl,150);
    const playlists=rows(lists).map(playlist).filter(Boolean);
    return {channel,...(handle.startsWith('@')&&{handle}),playlists,...following(lists)};
  }
  if(action==='playlist'&&playlistId(list)){
    const found=rows(await get('playlists',{...playlistFields,id:list})).find(row=>row?.id===list);
    const result=playlist(found);
    if(!result)throw Error('Playlist unavailable');
    return result;
  }
  if(action==='likes'){
    // LM is the signed-in channel's Liked Music playlist. General YouTube
    // ratings include unrelated videos and miss music outside category 10.
    // Pin each continuation to its original feed. Never switch on a partial
    // response, expired grant, rate limit or network failure.
    if(!pageToken||pageToken.startsWith('lm_')){
      try{
        const result=await readMusicPage({action:'items',playlistId:'LM',pageToken:pageToken?.slice(3)},get);
        return {songs:result.songs,...(result.nextPage&&{nextPage:'lm_'+result.nextPage})};
      }catch(error){
        if(pageToken||error.status!==404)throw error;
      }
    }
    const videos=await get('videos',{...details,...page,myRating:'like'});
    return {songs:rows(videos).map(v=>song(v,true)).filter(Boolean),...following(videos)};
  }
  if(action!=='items'||!playlistId(list))throw Error('Invalid playlist');
  const items=await get('playlistItems',{part:'contentDetails',playlistId:list,...page,
    fields:'nextPageToken,items(contentDetails(videoId))'});
  const ids=rows(items).map(r=>r?.contentDetails?.videoId).filter(videoId);
  const songs=new Map();
  if(ids.length){
    const videos=await get('videos',{...details,id:[...new Set(ids)].join(',')});
    for(const v of rows(videos)){
      const item=song(v,false);
      if(item)songs.set(item.id,item);
    }
  }
  // videos.list may reorder the result and omit inaccessible recordings.
  return {songs:ids.map(id=>songs.get(id)).filter(Boolean),...following(items)};
}

module.exports={readMusicPage};
