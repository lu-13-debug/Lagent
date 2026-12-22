import { useEffect, useRef, useState } from 'react';
import type { MobileEvent } from './types';

// 手机 SSE：断线重连带 after_seq；服务端裁掉游标后发 reset 触发全量重拉。
export function useServerEvents(token: string, onEvent: (event: MobileEvent | null) => void, onUnauthorized: () => void) {
  const [online, setOnline] = useState(false);
  const handler = useRef(onEvent);
  const unauthorized = useRef(onUnauthorized);
  useEffect(() => { handler.current = onEvent; unauthorized.current = onUnauthorized; }, [onEvent, onUnauthorized]);
  useEffect(() => {
    let stopped = false;
    const controller = new AbortController();
    const lastSeq = { current: 0 };
    const run = async () => {
      let delay = 1000;
      while (!stopped) {
        try {
          const suffix = lastSeq.current > 0 ? `?after_seq=${lastSeq.current}` : '';
          const response = await fetch(`/api/mobile/events${suffix}`, { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal, cache: 'no-store' });
          if (response.status === 401) { unauthorized.current(); return; }
          if (!response.ok || !response.body) throw new Error('events unavailable');
          setOnline(true); delay = 1000;
          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          while (!stopped) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            let split = buffer.indexOf('\n\n');
            while (split >= 0) {
              const chunk = buffer.slice(0, split); buffer = buffer.slice(split + 2);
              const eventName = chunk.split('\n').find(line => line.startsWith('event:'))?.slice(6).trim();
              const data = chunk.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
              if (eventName === 'reset') {
                let latestSeq = 0;
                try { latestSeq = Number(JSON.parse(data)?.latestSeq) || 0; } catch { /* 保留 0，下次全量重拉。 */ }
                lastSeq.current = Number.isSafeInteger(latestSeq) && latestSeq > 0 ? latestSeq : 0;
                handler.current({ type: 'reset', ticketId: null, payload: {} });
              } else if (data) {
                let parsed: MobileEvent | null = null;
                try { parsed = JSON.parse(data) as MobileEvent; } catch { /* 通知与心跳不是 Work 事件。 */ }
                if (parsed && Number.isSafeInteger(parsed.seq)) lastSeq.current = parsed.seq as number;
                handler.current(parsed);
              }
              split = buffer.indexOf('\n\n');
            }
          }
        } catch { if (stopped || controller.signal.aborted) return; }
        if (stopped) return;
        setOnline(false);
        await new Promise(resolve => setTimeout(resolve, delay));
        delay = Math.min(delay * 2, 10000);
      }
    };
    void run();
    return () => { stopped = true; controller.abort(); };
  }, [token]);
  return online;
}
