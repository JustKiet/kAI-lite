/** Every blue the kAI brand draws with, dark to light. The silk, the primary buttons and the theme all read it here. */
export const cobalt = {
  /** Stops of the silk on the sign-in screen. `brand` is the kAI cobalt. */
  silk: { night: '#050c1e', dusk: '#081c54', deep: '#0e38aa', brand: '#2370ff', light: '#78b0ff', pale: '#d6e6ff' },
  /** Primary buttons. White text keeps 4.5:1 on fold, base and sheen. The glow is brighter, so it stays clear of text. */
  button: { fold: '#0c3bc2', base: '#1b60f2', sheen: '#2769f3', glow: 'rgba(140, 190, 255, 0.85)' },
} as const;
