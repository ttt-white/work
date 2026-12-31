import type { Settings } from '@/mygo';

// Both the local sharing form and the Windows setup wizard submit a LAN
// port even when the field is hidden. Only ignore an unfinished hidden edit.
export function settingsForSave(settings: Settings, saved: Settings): Settings {
  const validPort = Number.isInteger(settings.port) && settings.port >= 1024 && settings.port <= 65535;
  return settings.mode === 'relay' && !validPort ? { ...settings, port: saved.port } : settings;
}
