import logo from './logo.webp';

/** The app icon: the white wordmark on cobalt silk. Decorative unless it gets a label. */
export function Logo({ size = 'var(--spacing-7)', label = '' }: { size?: string; label?: string }) {
  return <img src={logo} alt={label} style={{ display: 'block', width: size, height: size }} />;
}
