import { useCallback } from 'react';

/**
 * Outline of a box with Apple's continuous corners: the curve starts about 1.5 radii before the corner, so there is no
 * visible point where the straight edge ends. The numbers are the published fit of UIBezierPath's rounded rectangle.
 */
export function smoothCorners(width: number, height: number, radius: number) {
  const r = Math.min(radius, Math.min(width, height) / 2 / 1.528665);
  // One corner as (distance along the edge being left, distance along the edge being joined), in radii.
  const curve = [
    [1.528665, 0], [1.08849296, 0], [0.86840694, 0], [0.63149379, 0.07491139],
    [0.37282383, 0.16905956], [0.16905956, 0.37282383], [0.07491139, 0.63149379],
    [0, 0.86840694], [0, 1.08849296], [0, 1.528665],
  ].map(([a, b]) => [a * r, b * r]);
  const corner = (place: (a: number, b: number) => [number, number]) => {
    const [start, ...rest] = curve.map(([a, b]) => place(a, b).map((n) => +n.toFixed(2)).join(' '));
    return `${start}C${rest.join(' ')}`;
  };
  return `M${corner((a, b) => [width - a, b])}L${corner((a, b) => [width - b, height - a])}`
    + `L${corner((a, b) => [a, height - b])}L${corner((a, b) => [b, a])}Z`;
}

/**
 * Clips an element to continuous corners and follows its size. CSS `corner-shape` would do this, but WebKit lacks it. A
 * callback ref, so an element that replaces the first one (the layout changes with the window's width) is clipped too.
 */
export function useSmoothCorners<T extends HTMLElement>(radius: number) {
  return useCallback((element: T | null) => {
    if (!element) return;
    const clip = () => {
      element.style.clipPath = `path('${smoothCorners(element.offsetWidth, element.offsetHeight, radius)}')`;
    };
    clip();
    const observer = new ResizeObserver(clip);
    observer.observe(element);
    return () => observer.disconnect();
  }, [radius]);
}
