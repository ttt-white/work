// Pairing material is a fragment, never part of an HTTP request. A copy of
// the normal desktop link is equally valid for mobile paste and scanning.
const prefix = 'work://pair/v1#';
const legacyPrefix = 'chat://pair/v1#';

function normalizePairLink(link: string) {
  return link.startsWith(legacyPrefix) ? prefix + link.slice(legacyPrefix.length) : link;
}

export function mobileEntry(relay: string) {
  try {
    const url = new URL(relay);
    if (
      url.protocol !== 'wss:' ||
      url.username ||
      url.password ||
      (url.port && url.port !== '443') ||
      url.pathname !== '/' ||
      url.search ||
      url.hash
    )
      return '';
    return 'https://' + url.hostname + ':9443/mobile/';
  } catch {
    return '';
  }
}
export function mobilePairURL(entry: string, link: string) {
  const value = normalizePairLink(link);
  return entry && value.startsWith(prefix) ? entry + '#pair=' + value.slice(prefix.length) : '';
}
export function mobilePairLink(input: string, origin: string) {
  const value = normalizePairLink(input.trim());
  if (value.startsWith(prefix)) return value;
  if (value.startsWith(origin + '/mobile/#pair=')) return prefix + value.slice((origin + '/mobile/#pair=').length);
  throw new Error('请扫描这台中继上的 Work 配对二维码，或粘贴完整的 work://pair/v1#… 链接。');
}
