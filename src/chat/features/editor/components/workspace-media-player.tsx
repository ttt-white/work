import { Maximize, Minimize, Music2, Pause, Play, Volume1, Volume2, VolumeX } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { FileTabState } from '@/chat/store';
import { Button } from '@/chat/ui/button';
import { SelectField } from '@/chat/ui/select';
import { Slider } from '@/chat/ui/slider';
import { cn } from '@/lib/class-names';

const playback = new WeakMap<FileTabState,{version:string;time:number;speed:number}>();
const sound = {level:1, muted:false};
const speeds = [0.5,0.75,1,1.25,1.5,1.75,2].map(rate=>({value:String(rate),label:rate+'×'}));

function timestamp(value:number){
  const seconds=Math.max(0,Math.floor(value));
  const pad=(n:number)=>String(n).padStart(2,'0');
  return (seconds>=3600?Math.floor(seconds/3600)+':':'')+pad(Math.floor(seconds/60)%60)+':'+pad(seconds%60);
}

export function WorkspaceMediaPlayer({tab,kind,version,src,size,reveal,failed}:{
 tab:FileTabState;kind:'video'|'audio';version:string;src:string;size:string;reveal:ReactNode;failed:()=>void;
}) {
 const container=useRef<HTMLDivElement>(null);
 const player=useRef<HTMLMediaElement|null>(null);
 const [playing,setPlaying]=useState(false);
 const [duration,setDuration]=useState(0);
 const [time,setTime]=useState(0);
 const [volume,setVolume]=useState(sound.level);
 const [muted,setMuted]=useState(sound.muted);
 const [speed,setSpeed]=useState(1);
 const [full,setFull]=useState<HTMLElement|null>(null);
 const [error,setError]=useState('');
 const video=kind==='video';
 const quiet=muted||volume===0;
 const Volume=quiet?VolumeX:volume<0.5?Volume1:Volume2;
 const toggle=()=>{
   const media=player.current;
   if(!media)return;
   setError('');
   if(media.paused||media.ended)void media.play().catch((cause:unknown)=>{
     if(media===player.current && !(cause instanceof DOMException && cause.name==='AbortError'))setError('无法开始播放，请重试。');
   });
   else media.pause();
 };
 const mute=()=>{
   const media=player.current;
   if(!media)return;
   if(media.volume===0)media.volume=0.5;
   media.muted=!quiet;
 };
 const seek=(value:number)=>{
   const media=player.current;
   if(!media||!duration)return;
   media.currentTime=Math.max(0,Math.min(duration,value));
   setTime(media.currentTime);
 };
 const zoom=async()=>{
   try{
     if(document.fullscreenElement===container.current)await document.exitFullscreen();
     else await container.current?.requestFullscreen();
   }catch{setError('当前窗口不支持全屏播放。')}
 };
 const key=(event:KeyboardEvent<HTMLDivElement>)=>{
   if(event.target!==event.currentTarget||event.altKey||event.metaKey||event.ctrlKey||event.nativeEvent.isComposing)return;
   if(event.key===' '||event.key==='k')toggle();
   else if(event.key==='ArrowLeft'||event.key==='ArrowRight')seek(time+(event.key==='ArrowLeft'?-5:5));
   else if(event.key==='m')mute();
   else if(event.key==='f'&&video&&document.fullscreenEnabled)void zoom();
   else return;
   event.preventDefault();event.stopPropagation();
 };
 useEffect(()=>{
   const media=player.current;
   if(!media)return;
   const updateFull=()=>setFull(document.fullscreenElement===container.current ? container.current:null);
   const updateVolume=()=>{
     sound.level=media.volume;sound.muted=media.muted;
     setVolume(media.volume);setMuted(media.muted);
   };
   const restore=()=>{
     if(Number.isFinite(media.duration))setDuration(media.duration);
     const saved=playback.get(tab);
     if(saved?.version!==version)return;
     media.playbackRate=saved.speed;
     if(Number.isFinite(media.duration))media.currentTime=Math.min(media.duration,saved.time);
   };
   media.volume=sound.level;media.muted=sound.muted;
   media.addEventListener('volumechange',updateVolume);
   document.addEventListener('fullscreenchange',updateFull);
   if(media.readyState>=1)restore();
   else media.addEventListener('loadedmetadata',restore,{once:true});
   return ()=>{
     media.removeEventListener('loadedmetadata',restore);
     media.removeEventListener('volumechange',updateVolume);
     document.removeEventListener('fullscreenchange',updateFull);
     if(media.readyState>=1)playback.set(tab,{version,time:media.ended?0:media.currentTime,speed:media.playbackRate});
     media.pause();
   };
 },[tab,version]);
 const Media=kind;
 return <div ref={container} data-document-kind={kind} data-media-viewer="" className="@container flex min-h-0 min-w-0 flex-1 flex-col bg-background">
  <div tabIndex={0} role="group" aria-label={tab.title+' 播放器'} onKeyDown={key}
    className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 overflow-hidden p-4 outline-none focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset">
    {!video&&<><Music2 className="size-10 shrink text-muted-foreground"/><span className="max-w-full truncate text-sm font-medium">{tab.title}</span></>}
    <Media ref={node=>{player.current=node}} aria-label={tab.title} src={src} playsInline preload="metadata"
      className={cn('max-h-full min-h-0 max-w-full object-contain', video?'cursor-pointer':'hidden')}
      onClick={toggle} onContextMenu={e=>e.preventDefault()}
      onPlaying={()=>setPlaying(true)} onPause={()=>setPlaying(false)} onEnded={()=>setPlaying(false)}
      onTimeUpdate={e=>setTime(e.currentTarget.currentTime)} onRateChange={e=>setSpeed(e.currentTarget.playbackRate)}
      onDurationChange={e=>setDuration(Number.isFinite(e.currentTarget.duration)?e.currentTarget.duration:0)} onError={failed}/>
  </div>
  {error&&<p role="alert" className="px-3 py-1 text-xs text-destructive">{error}</p>}
  <div role="group" aria-label="播放控制" className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-t border-border px-3 py-2 text-xs text-muted-foreground tabular-nums">
    <Button type="button" variant="ghost-muted" size="icon-sm" onClick={toggle} aria-label={playing?'暂停':'播放'}>{playing?<Pause/>:<Play/>}</Button>
    <span>{timestamp(time)}</span>
    <Slider className="h-6 min-w-14 flex-1" value={[time]} max={duration||1} step={0.01} disabled={!duration} onValueChange={([position])=>seek(position??0)} thumbLabels={['播放进度']} thumbValueLabels={[timestamp(time)+' / '+timestamp(duration)]}/>
    <span>{duration?timestamp(duration):'--:--'}</span>
    <Button type="button" variant="ghost-muted" size="icon-xs" onClick={mute} aria-label={quiet?'取消静音':'静音'}><Volume/></Button>
    <Slider className="h-6 w-16" value={[quiet?0:volume]} min={0} max={1} step={0.01} onValueChange={([next])=>{if(player.current&&next!=null){player.current.volume=next;player.current.muted=false}}} thumbLabels={['音量']} thumbValueLabels={[Math.round((quiet?0:volume)*100)+'%']}/>
    <SelectField size="xs" className="w-20" label="播放速度" portalContainer={full} options={speeds} value={String(speed)} change={v=>{if(player.current)player.current.playbackRate=Number(v)}}/>
    {video&&document.fullscreenEnabled&&<Button type="button" variant="ghost-muted" size="icon-xs" onClick={()=>void zoom()} aria-label={full?'退出全屏':'全屏'}>{full?<Minimize/>:<Maximize/>}</Button>}
    {!full&&<><span className="ml-auto">{size}</span>{reveal}</>}
  </div>
 </div>;
}
