import { titleOnOverflow } from '@/chat/shared/lib/title-on-overflow';
import { useState, useEffect } from 'react';
import { isMyGo } from 'mygo-runtime';
import { Monitor, ShieldCheck, WifiOff } from 'lucide-react';
import { events, RemoteService, type Host } from '@/mygo';
import { hostName, isRemote, linkLabel, setRemoteOffline } from '../../../shared/lib/remote-window';
import { useShellActions } from '../../../store';
import { Button } from '../../../ui/button';

export function RemoteStatus() {
  const actions = useShellActions();
  const [status, setStatus] = useState<Host>();
  const [pending, setPending] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    if (!isMyGo()) return;
    let stopped = false;
    let timer: number;
    let offline = false;
    let generation = 0;
    let busy=false,again=false,steady=0;
    const wake=()=>{window.clearTimeout(timer);steady=0;if(!document.hidden)void poll();};
    async function poll() {
      if(stopped||document.hidden)return;
      if(busy){again=true;return;}
      busy=true;
      try {
        if (!isRemote) {
          const approval = await RemoteService.pending();
          if (!stopped) setPending(approval?.device.name ?? '');
          return;
        }
        const next = await RemoteService.windowHost();
        if (stopped) return;
        setRemoteOffline(!next.connected);
        setStatus(next);
        setError('');
        if ((offline || (generation > 0 && generation !== next.generation)) && next.connected)
          window.dispatchEvent(new Event('work:reconnected'));
        offline = !next.connected;
        if (next.connected) generation = next.generation;
      } catch (e) {
        if (!stopped && isRemote) {
          offline = true;
          setRemoteOffline(true);
          setError(String(e));
        }
      } finally {
        busy=false;
        const delay=again?0:offline?1500:Math.min(30000,(isRemote?3000:6000)*2**Math.min(steady++,4));
        again=false;
        if (!stopped&&!document.hidden) timer = window.setTimeout(poll,delay);
      }
    }
    const off=events.remoteStatusChanged.on(wake);
    document.addEventListener('visibilitychange',wake);
    window.addEventListener('online',wake);
    void poll();
    return () => {
      off();document.removeEventListener('visibilitychange',wake);window.removeEventListener('online',wake);
      stopped = true;
      window.clearTimeout(timer);
    };
  }, []);
  if (!isRemote)
    return pending ? (
      <Button className="app-status-btn" variant="plain" onClick={() => actions.openSettings('remote')}>
        <ShieldCheck />
        {pending} 请求配对
      </Button>
    ) : null;
  const connected = status?.connected && !error;
  return (
    <span role="status" className="app-status-item" title={error || status?.error || undefined}>
      {connected ? <Monitor className="size-3.5 text-emerald-500" /> : <WifiOff className="size-3.5 text-amber-500" />}
      <span className="max-w-36 truncate" ref={titleOnOverflow(error || status?.error ? undefined : hostName)}>
        {hostName}
      </span>
      {connected
        ? linkLabel(status.via) + ' · ' + status.latency + ' ms'
        : status || error
          ? '主机离线 · 已暂停写入'
          : '正在连接…'}
    </span>
  );
}
