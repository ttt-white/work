type Colors = {
  background: string;
  surface: string;
  sidebar: string;
  foreground: string;
  muted: string;
  accent: string;
  onAccent: string;
};

export const THEME_STYLES = [
  {
    id: 'default',
    name: '经典',
    description: '干净克制，专注内容',
    light: {
      background: '#ffffff',
      surface: '#ffffff',
      sidebar: '#f5f5f7',
      foreground: '#1d1d1f',
      muted: '#626268',
      accent: '#0066d6',
      onAccent: '#ffffff',
    },
    dark: {
      background: '#1c1c1e',
      surface: '#242426',
      sidebar: '#242426',
      foreground: '#f5f5f7',
      muted: '#acacb2',
      accent: '#0974df',
      onAccent: '#ffffff',
    },
  },
  {
    id: 'technology',
    name: '科技风',
    description: '冰蓝与青色，清晰利落',
    light: {
      background: '#f2f8fc',
      surface: '#ffffff',
      sidebar: '#e5eff7',
      foreground: '#132c40',
      muted: '#526d82',
      accent: '#036b9c',
      onAccent: '#ffffff',
    },
    dark: {
      background: '#0b1423',
      surface: '#111f33',
      sidebar: '#101d30',
      foreground: '#deedf9',
      muted: '#94acc4',
      accent: '#5dd9f5',
      onAccent: '#082333',
    },
  },
  {
    id: 'rose',
    name: '玫瑰色',
    description: '柔和玫瑰，温暖细腻',
    light: {
      background: '#fff7f8',
      surface: '#fffcfd',
      sidebar: '#fae9ee',
      foreground: '#47232f',
      muted: '#8b5c6c',
      accent: '#b52c59',
      onAccent: '#ffffff',
    },
    dark: {
      background: '#21131b',
      surface: '#2e1c26',
      sidebar: '#301c27',
      foreground: '#f9e4ed',
      muted: '#c39aaa',
      accent: '#f59bb9',
      onAccent: '#3c1324',
    },
  },
  {
    id: 'violet',
    name: '暮光紫',
    description: '淡紫与暮色，安静灵动',
    light: {
      background: '#f8f6ff',
      surface: '#fefcff',
      sidebar: '#eee8fa',
      foreground: '#33234f',
      muted: '#705c89',
      accent: '#7440bd',
      onAccent: '#ffffff',
    },
    dark: {
      background: '#1a1429',
      surface: '#251d38',
      sidebar: '#271e3c',
      foreground: '#eee5ff',
      muted: '#b0a0cb',
      accent: '#c3a0fa',
      onAccent: '#2e164c',
    },
  },
  {
    id: 'forest',
    name: '森林绿',
    description: '自然苔绿，沉静舒适',
    light: {
      background: '#f4f9f5',
      surface: '#fcfefb',
      sidebar: '#e5efe7',
      foreground: '#213b2b',
      muted: '#4f6b58',
      accent: '#286943',
      onAccent: '#ffffff',
    },
    dark: {
      background: '#111d18',
      surface: '#1a2a22',
      sidebar: '#1d2e25',
      foreground: '#e2f0e6',
      muted: '#99b5a2',
      accent: '#8dd4a2',
      onAccent: '#123320',
    },
  },
  {
    id: 'sand',
    name: '暖沙金',
    description: '纸感暖沙，柔和耐看',
    light: {
      background: '#fcf8f0',
      surface: '#fffdf7',
      sidebar: '#f2e9d9',
      foreground: '#493923',
      muted: '#786548',
      accent: '#94631b',
      onAccent: '#ffffff',
    },
    dark: {
      background: '#211c14',
      surface: '#2e271c',
      sidebar: '#31291d',
      foreground: '#f3ead9',
      muted: '#beac8c',
      accent: '#e5bc73',
      onAccent: '#39260b',
    },
  },
  {
    id: 'liquid-glass',
    name: '液态玻璃',
    description: '半透明导航与随动高光，内容保持清晰',
    light: {
      background: '#f7f9fc',
      surface: '#ffffff',
      sidebar: '#edf2f8',
      foreground: '#192331',
      muted: '#536176',
      accent: '#0062cd',
      onAccent: '#ffffff',
    },
    dark: {
      background: '#141a23',
      surface: '#242e3c',
      sidebar: '#1b2532',
      foreground: '#f2f6fc',
      muted: '#b0bfd1',
      accent: '#8ac3ff',
      onAccent: '#112b45',
    },
  },
  {
    id: 'frosted-glass',
    name: '雾面磨砂',
    description: '柔雾浮层与哑光边缘，安静有层次',
    light: {
      background: '#f4f6f8',
      surface: '#fcfdff',
      sidebar: '#e7ebf0',
      foreground: '#25303c',
      muted: '#57616f',
      accent: '#405b83',
      onAccent: '#ffffff',
    },
    dark: {
      background: '#191d24',
      surface: '#282f3a',
      sidebar: '#222934',
      foreground: '#eef2f8',
      muted: '#b4bdca',
      accent: '#acbedb',
      onAccent: '#1c2b40',
    },
  },
  {
    id: 'porcelain',
    name: '柔光陶瓷',
    description: '温润实色与柔和浮雕，细节清晰',
    light: {
      background: '#faf9f6',
      surface: '#ffffff',
      sidebar: '#efede8',
      foreground: '#343430',
      muted: '#65635d',
      accent: '#526550',
      onAccent: '#ffffff',
    },
    dark: {
      background: '#1b1c1b',
      surface: '#2a2c29',
      sidebar: '#242722',
      foreground: '#f3f3ec',
      muted: '#b7baae',
      accent: '#becbb1',
      onAccent: '#283422',
    },
  },
] as const satisfies readonly { id: string; name: string; description: string; light: Colors; dark: Colors }[];

export type ThemeStyle = (typeof THEME_STYLES)[number]['id'];
export type ThemeMaterial = 'none' | 'liquid' | 'frosted' | 'porcelain';

export function themeMaterial(style: ThemeStyle): ThemeMaterial {
  if (style === 'liquid-glass') return 'liquid';
  if (style === 'frosted-glass') return 'frosted';
  if (style === 'porcelain') return 'porcelain';
  return 'none';
}

// Web materials are confined to the functional layer. The content colors above
// remain opaque. Glass text roles below retain contrast over any backdrop.
function materialTokens(material: ThemeMaterial, mode: 'light' | 'dark', colors: Colors): Record<string, string> {
  if (material === 'none') return {};
  const dark = mode === 'dark';
  const liquid = material === 'liquid';
  const porcelain = material === 'porcelain';
  return {
    '--work-material-surface': porcelain
      ? colors.surface
      : liquid
        ? dark
          ? 'rgba(36, 46, 60, 0.78)'
          : 'rgba(255, 255, 255, 0.72)'
        : dark
          ? 'rgba(40, 47, 58, 0.96)'
          : 'rgba(252, 253, 255, 0.96)',
    '--work-material-solid': colors.surface,
    '--work-material-border': dark ? '#566274' : porcelain ? '#c8c7bd' : '#a9b8cb',
    '--work-material-highlight': dark ? 'rgba(255, 255, 255, 0.13)' : 'rgba(255, 255, 255, 0.95)',
    ...(liquid
      ? {
          '--destructive': dark ? '#ffa59e' : '#a82018',
          '--destructive-fill': dark ? '#be302a' : '#bf3028',
          // Tested against the fill composited over both black and white.
          // Keep the content palette independent from translucent surfaces.
          '--work-material-muted': dark ? '#d0dceb' : '#354359',
          '--work-material-accent': dark ? '#b8ddff' : '#004187',
          '--work-material-destructive': dark ? '#ffd2cc' : '#7e211b',
          '--work-material-success': dark ? '#b5e7c6' : '#1c4c2a',
          '--work-material-warning': dark ? '#ffe9a3' : '#624200',
        }
      : {}),
    '--work-material-shadow': porcelain
      ? dark
        ? 'inset 0 1px 0 rgba(255,255,255,0.1), 0 8px 20px rgba(0,0,0,0.32)'
        : 'inset 0 1px 0 #ffffff, 0 8px 20px rgba(64,61,45,0.13)'
      : liquid
        ? dark
          ? 'inset 0 1px 0 rgba(255,255,255,0.16), 0 12px 36px rgba(0,0,0,0.4)'
          : 'inset 0 1px 0 #ffffff, 0 12px 36px rgba(33,58,91,0.2)'
        : dark
          ? 'inset 0 1px 0 rgba(255,255,255,0.07), 0 8px 28px rgba(0,0,0,0.35)'
          : 'inset 0 1px 0 rgba(255,255,255,0.8), 0 8px 28px rgba(47,62,84,0.15)',
    '--work-material-blur': porcelain ? '0px' : liquid ? '20px' : '36px',
    '--work-material-saturation': porcelain ? '100%' : liquid ? '150%' : '110%',
  };
}

export function isThemeStyle(value: unknown): value is ThemeStyle {
  return THEME_STYLES.some((theme) => theme.id === value);
}

export function builtinThemePalette(
  style: ThemeStyle,
  mode: 'light' | 'dark',
): { base: 'light' | 'dark'; tokens: Record<string, string> } | undefined {
  if (style === 'default') return undefined;
  const theme = THEME_STYLES.find((theme) => theme.id === style) ?? THEME_STYLES[0];
  const colors = theme[mode];
  const mix = (color: string, amount: number, base: string = colors.background) =>
    `color-mix(in srgb, ${color} ${amount}%, ${base})`;
  const muted = mix(colors.foreground, mode === 'dark' ? 8 : 5);
  const hover = mix(colors.accent, mode === 'dark' ? 16 : 10, colors.surface);
  const border = mix(colors.accent, mode === 'dark' ? 25 : 20);
  return {
    base: mode,
    tokens: {
      ...materialTokens(themeMaterial(style), mode, colors),
      '--background': colors.background,
      '--foreground': colors.foreground,
      '--card': colors.surface,
      '--card-foreground': colors.foreground,
      '--popover': colors.surface,
      '--popover-foreground': colors.foreground,
      '--primary': colors.accent,
      '--primary-foreground': colors.onAccent,
      '--secondary': muted,
      '--secondary-foreground': colors.foreground,
      '--muted': muted,
      '--muted-foreground': colors.muted,
      '--accent': hover,
      '--accent-foreground': colors.foreground,
      '--border': border,
      '--input': border,
      '--ring': colors.accent,
      // Categorical colors remain vivid across theme styles.
      '--chart-1': mode === 'dark' ? '#94a1ff' : '#626bd4',
      '--chart-2': mode === 'dark' ? '#f3a25d' : '#df8537',
      '--chart-3': mode === 'dark' ? '#50c9b3' : '#269e8d',
      '--chart-4': mode === 'dark' ? '#f18cba' : '#cb6393',
      '--chart-5': mode === 'dark' ? '#bd94ee' : '#9061bf',
      '--chart-6': mode === 'dark' ? '#98cc6b' : '#699e3b',
      '--chart-7': mode === 'dark' ? '#e8cf56' : '#cbad28',
      '--chart-8': mode === 'dark' ? '#ff8791' : '#d95861',
      '--chart-9': mode === 'dark' ? '#73c4ed' : '#3f9cce',
      '--chart-10': mode === 'dark' ? '#d3a76b' : '#a47b48',
      '--chart-11': mode === 'dark' ? '#d584dd' : '#a34baa',
      '--chart-12': mode === 'dark' ? '#65d1da' : '#30a7b3',
      '--usage-chart-lightness-0': mode === 'dark' ? '0.73' : '0.59',
      '--usage-chart-lightness-1': mode === 'dark' ? '0.63' : '0.70',
      '--theme-accent': colors.accent,
      '--sidebar': colors.sidebar,
      '--sidebar-foreground': colors.foreground,
      '--sidebar-primary': colors.accent,
      '--sidebar-primary-foreground': colors.onAccent,
      '--sidebar-accent': hover,
      '--sidebar-accent-foreground': colors.foreground,
      '--sidebar-border': border,
      '--sidebar-ring': colors.accent,
      '--worktree-sidebar': colors.sidebar,
      '--worktree-sidebar-foreground': colors.foreground,
      '--worktree-sidebar-accent': hover,
      '--worktree-sidebar-border': border,
      '--worktree-sidebar-section-divider': border,
      '--work-field': mix(colors.accent, mode === 'dark' ? 10 : 6),
      '--work-hover': hover,
      '--work-active': mix(colors.accent, mode === 'dark' ? 22 : 15),
      '--work-selection': mix(colors.accent, mode === 'dark' ? 22 : 11),
      '--work-selection-foreground': colors.foreground,
      '--work-divider': border,
      '--app-canvas': colors.background,
      '--shell-frame': colors.sidebar,
      '--shell-content-bg': colors.background,
      '--floating-surface': colors.surface,
      '--dialog-surface': colors.surface,
      '--panel-surface': colors.surface,
      '--floating-border-default': border,
      '--panel-border-default': border,
      '--menu-border-default': border,
      '--menu-separator-default': border,
      '--editor-surface': colors.background,
      '--radius': style === 'technology' ? '0.375rem' : style === 'rose' ? '0.75rem' : '0.5rem',
    },
  };
}
