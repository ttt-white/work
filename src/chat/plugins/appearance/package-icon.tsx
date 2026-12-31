import { Puzzle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { PluginService, type Manifest } from '../../../mygo';
import { versionKey } from '../model';

// The rail, menu and market share one transfer per installed package digest.
// Never give a manifest-supplied URL, path or SVG to the trusted renderer.
const icons = new Map<string, Promise<string>>();
function fetchIcon(key: string, hash: string, panel: string, version: string) {
  const cached = icons.get(version);
  if (cached) return cached;
  const request = PluginService.asset(key, hash, 'panelIcon', panel)
    .then((url) => {
      if (!url.startsWith('data:image/png;base64,') || url.length > 175000) throw new Error('插件图标无效');
      return url;
    })
    .catch(() => {
      if (icons.get(version) === request) icons.delete(version);
      return '';
    });
  icons.set(version, request);
  if (icons.size > 32) icons.delete(icons.keys().next().value!);
  return request;
}

export function PackageIcon({ manifest, className }: { manifest: Manifest; className?: string | undefined }) {
  const version = versionKey(manifest);
  const panel = manifest.items.find((c) => c.kind === 'panels' && c.icon === 'icon.png');
  if (!panel || !manifest.hash) return <Puzzle className={className} />;
  return (
    <VerifiedIcon
      key={version}
      version={version}
      plugin={manifest.key}
      hash={manifest.hash}
      panel={panel.id}
      className={className}
    />
  );
}

function VerifiedIcon({
  version,
  plugin,
  hash,
  panel,
  className,
}: {
  version: string;
  plugin: string;
  hash: string;
  panel: string;
  className?: string | undefined;
}) {
  const [url, setURL] = useState('');
  useEffect(() => {
    let active = true;
    void fetchIcon(plugin, hash, panel, version).then((src) => {
      if (active) setURL(src);
    });
    return () => {
      active = false;
    };
  }, [plugin, hash, panel, version]);
  if (!url) return <Puzzle className={className} />;
  return (
    <svg aria-hidden data-plugin-icon="" width="16" height="16" viewBox="0 0 24 24" className={className}>
      <image href={url} width="24" height="24" />
    </svg>
  );
}
