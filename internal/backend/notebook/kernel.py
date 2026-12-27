"""A local, per-tab Jupyter bridge. stdin EOF also handles application exit."""
import json
import os
import queue
import sys
import tempfile
import threading

# Reserve a pipe for structured replies, away from libraries' diagnostic output.
replies = os.fdopen(os.dup(1), 'wb', buffering=0)
os.dup2(2, 1)
sys.stdout = sys.stderr


def reply(status, **data):
    payload = json.dumps(dict(status=status, **data), ensure_ascii=False, allow_nan=False)
    replies.write((payload + '\n').encode('utf-8', errors='replace'))


try:
    import ipykernel
    from jupyter_client.manager import KernelManager
    from jupyter_client.kernelspec import KernelSpec
except ImportError:
    reply('missing')
    sys.exit(0)


class Cell:
    """Accumulate persistent nbformat outputs, with a byte budget for each run."""
    def __init__(self):
        self.reset()

    def reset(self):
        self.rows = []
        self.targets = {}
        self.remaining = 512 * 1024
        self.pending_clear = False
        self.full = False

    def output(self, message):
        kind = message['msg_type']
        data = message['content']
        if kind == 'clear_output':
            if data.get('wait'):
                self.pending_clear = True
            else:
                self.reset()
            return
        if kind not in ('stream', 'error', 'display_data', 'update_display_data', 'execute_result'):
            return
        if self.pending_clear:
            self.reset()
        if self.full:
            return
        display = data.get('transient', {}).get('display_id')
        if kind == 'stream':
            item = dict(output_type=kind, name=data['name'], text=data['text'])
        elif kind == 'error':
            item = dict(output_type=kind, ename=data['ename'], evalue=data['evalue'], traceback=data['traceback'])
        else:
            item = dict(output_type='display_data', data=data['data'], metadata=data.get('metadata', {}))
            if kind == 'execute_result':
                item.update(output_type=kind, execution_count=data.get('execution_count'))
        targets = self.targets.get(display, []) if kind == 'update_display_data' else []
        self.remaining -= len(json.dumps(item, ensure_ascii=False).encode('utf-8')) * max(1, len(targets))
        if self.remaining < 0 or len(self.rows) >= 199:
            self.rows.append(dict(output_type='stream', name='stderr', text='输出过多，已截断。\n'))
            self.full = True
        elif kind == 'update_display_data':
            for target in targets:
                target.update(data=item['data'], metadata=item['metadata'])
        elif kind == 'stream' and self.rows and self.rows[-1].get('name') == item['name']:
            self.rows[-1]['text'] += item['text']
        else:
            if display:
                self.targets.setdefault(display, []).append(item)
            self.rows.append(item)


def main():
    # A user's registered python3 kernelspec may name a different environment.
    # Prefer a private local socket directory to opening loopback ports.
    sockets = tempfile.TemporaryDirectory(prefix='work-ipynb-', dir='/tmp') if os.name == 'posix' else None
    manager = (KernelManager(transport='ipc', ip=os.path.join(sockets.name, 'kernel'))
               if sockets else KernelManager(ip='127.0.0.1'))
    manager._kernel_spec = KernelSpec(
        argv=[sys.executable, '-I', '-m', 'ipykernel_launcher', '-f', '{connection_file}'],
        display_name='Python', language='python')
    manager.start_kernel()
    jobs = queue.Queue()
    closing = threading.Event()

    # Keep the control pipe responsive during long-running code and startup.
    def reader():
        try:
            for line in sys.stdin.buffer:
                request = json.loads(line)
                if request['op'] == 'stop':
                    break
                if request['op'] == 'interrupt':
                    manager.interrupt_kernel()
                elif request['op'] == 'run':
                    jobs.put(request['code'])
        finally:
            closing.set()
            try:
                manager.shutdown_kernel(now=True)
            finally:
                if sockets:
                    sockets.cleanup()
                os._exit(0)

    threading.Thread(target=reader, daemon=True).start()
    client = manager.client()
    client.start_channels()
    try:
        client.wait_for_ready(timeout=45)
        reply('ready')
        while True:
            try:
                code = jobs.get(timeout=1)
            except queue.Empty:
                if not manager.is_alive():
                    break
                continue
            cell = Cell()
            result = client.execute_interactive(code, allow_stdin=False, output_hook=cell.output)
            response = result['content']
            reply(response.get('status', 'error'), count=response.get('execution_count'), outputs=cell.rows)
    finally:
        if not closing.is_set():
            client.stop_channels()
            manager.shutdown_kernel(now=True)


main()
