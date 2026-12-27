/** Reduced motion, from the operating system or Settings › Appearance › Motion (shell/preferences.ts). */
export const reducedMotion = () => document.documentElement.dataset.motion === 'reduce'
  || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
