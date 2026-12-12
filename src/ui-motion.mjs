const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const active = new Map();
const motion = {
  feedback: [{ opacity: .65 }, { opacity: 1 }],
  content: [{ opacity: .82 }, { opacity: 1 }],
  insert: [{ opacity: .65, transform: 'translateY(-4px)' }, { opacity: 1, transform: 'none' }],
};

reducedMotion.addEventListener('change', ({ matches }) => {
  if (matches) for (const animation of active.values()) animation.cancel();
});

export function playMotion(element, kind) {
  if (!element || reducedMotion.matches) return;
  active.get(element)?.cancel();
  const durationToken = kind === 'feedback' ? '--motion-feedback' : '--motion-content';
  const style = getComputedStyle(element);
  const duration = Number.parseFloat(style.getPropertyValue(durationToken));
  const animation = element.animate(motion[kind], { duration, easing: style.getPropertyValue('--motion-ease').trim() });
  active.set(element, animation);
  const remove = () => { if (active.get(element) === animation) active.delete(element); };
  animation.finished.then(remove, remove);
}
