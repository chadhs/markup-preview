const storageKeys = {
  mode: 'markup-preview-theme',
  light: 'markup-preview-light-theme',
  dark: 'markup-preview-dark-theme',
  sansSerifHeadings: 'markup-preview-sans-serif-headings',
  contentWidth: 'markup-preview-content-width',
};

export function normalizePreferences(preferences = {}) {
  return {
    contentWidth: ['reading', 'full'].includes(preferences.contentWidth) ? preferences.contentWidth : 'reading',
    mode: ['system', 'light', 'dark'].includes(preferences.mode) ? preferences.mode : 'system',
    light: ['light', 'solarized-light'].includes(preferences.light) ? preferences.light : 'light',
    dark: ['dark', 'solarized-dark'].includes(preferences.dark) ? preferences.dark : 'dark',
    sansSerifHeadings: preferences.sansSerifHeadings === true || preferences.sansSerifHeadings === 'true',
  };
}

export function readPreferences(storage) {
  return normalizePreferences(Object.fromEntries(Object.entries(storageKeys).map(([name, key]) => [name, storage.getItem(key)])));
}

export function savePreferences(storage, preferences) {
  const normalized = normalizePreferences(preferences);
  for (const [name, key] of Object.entries(storageKeys)) storage.setItem(key, String(normalized[name]));
}

export function resolveTheme(preferences, systemDark) {
  const normalized = normalizePreferences(preferences);
  const mode = normalized.mode === 'system' ? (systemDark ? 'dark' : 'light') : normalized.mode;
  return { theme: normalized[mode], colorScheme: mode };
}

export function initializeAppearance() {
  const button = document.querySelector('#appearance-button');
  const panel = document.querySelector('#appearance-panel');
  const widthToggle = document.querySelector('#toggle-content-width');
  const controls = {
    contentWidth: document.querySelector('#content-width'),
    mode: document.querySelector('#appearance-mode'),
    light: document.querySelector('#light-theme'),
    dark: document.querySelector('#dark-theme'),
    sansSerifHeadings: document.querySelector('#sans-serif-headings'),
  };
  const systemAppearance = window.matchMedia('(prefers-color-scheme: dark)');
  let preferences = readPreferences(localStorage);
  function apply() {
    const { theme, colorScheme } = resolveTheme(preferences, systemAppearance.matches);
    if (document.documentElement.dataset.theme !== theme) document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = colorScheme;
    document.documentElement.dataset.headingFont = preferences.sansSerifHeadings ? 'sans-serif' : 'default';
    document.documentElement.dataset.contentWidth = preferences.contentWidth;
    const fullWidth = preferences.contentWidth === 'full';
    widthToggle.setAttribute('aria-pressed', String(fullWidth));
    widthToggle.title = fullWidth ? 'Use reading width' : 'Use full width';
    widthToggle.setAttribute('aria-label', widthToggle.title);
    for (const [name, control] of Object.entries(controls)) {
      if (control.type === 'checkbox') control.checked = preferences[name];
      else control.value = preferences[name];
    }
    void window.markupPreview.windowTheme(theme).catch(() => {});
  }
  for (const [name, control] of Object.entries(controls)) {
    control.addEventListener('change', () => {
      preferences = normalizePreferences({ ...preferences, [name]: control.type === 'checkbox' ? control.checked : control.value });
      savePreferences(localStorage, preferences);
      apply();
    });
  }
  widthToggle.addEventListener('click', () => {
    preferences = normalizePreferences({ ...preferences, contentWidth: preferences.contentWidth === 'full' ? 'reading' : 'full' });
    savePreferences(localStorage, preferences);
    apply();
  });
  systemAppearance.addEventListener('change', apply);
  apply();

  function positionPanel() {
    const anchor = button.getBoundingClientRect();
    panel.style.left = `${Math.max(12, Math.min(anchor.right - panel.offsetWidth, window.innerWidth - panel.offsetWidth - 12))}px`;
    panel.style.top = `${anchor.bottom + 8}px`;
  }
  panel.addEventListener('toggle', () => {
    const open = panel.matches(':popover-open');
    button.setAttribute('aria-expanded', String(open));
    if (open) {
      positionPanel();
      controls.mode.focus();
    }
  });
  window.addEventListener('resize', () => { if (panel.matches(':popover-open')) positionPanel(); });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !panel.matches(':popover-open')) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    panel.hidePopover();
    button.focus();
  }, { capture: true });
}
