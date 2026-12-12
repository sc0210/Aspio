/**
 * The bottom sheet follows a phone keyboard: pinned to the visible part of the
 * screen while it is up, back to the full screen when it closes. iOS left the
 * sheet painted at the keyboard-open size otherwise, cut off at the old line.
 */
import { act, render, screen } from '@testing-library/react';
import { Modal } from '@/components/ui/Modal';

jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string) => k }) }));

class FakeViewport extends EventTarget { height = 844; offsetTop = 0; scale = 1; }
const vv = new FakeViewport();

beforeAll(() => {
  Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: 844, configurable: true });
});

// The dialog root holds the overlay, then the flex container the sheet sits in.
const layers = () => {
  const [overlay, container] = Array.from(screen.getByRole('dialog').children) as HTMLElement[];
  return { overlay, container };
};

it('pins the sheet above the keyboard and lets go when it closes', () => {
  render(<Modal isOpen onClose={jest.fn()} title="分攤這筆支出"><input aria-label="mine" /></Modal>);
  expect(layers().container.style.height).toBe('');

  act(() => { vv.height = 450; vv.offsetTop = 20; vv.dispatchEvent(new Event('resize')); });
  expect(layers().container.style.height).toBe('450px');
  expect(layers().container.style.top).toBe('20px');
  expect(layers().overlay.style.height).toBe('450px');
  // The sheet itself fits too, so its title and close button stay on screen.
  expect((layers().container.firstElementChild as HTMLElement).style.maxHeight).toBe('450px');

  act(() => { vv.height = 844; vv.offsetTop = 0; vv.dispatchEvent(new Event('resize')); });
  expect(layers().container.style.height).toBe('');
  expect(layers().overlay.style.height).toBe('');
});

it('ignores a toolbar collapsing (a small change is not a keyboard)', () => {
  render(<Modal isOpen onClose={jest.fn()} title="t"><p>x</p></Modal>);
  act(() => { vv.height = 800; vv.dispatchEvent(new Event('resize')); });
  expect(layers().container.style.height).toBe('');
  act(() => { vv.height = 844; vv.dispatchEvent(new Event('resize')); });
});

it('ignores a pinch zoom (the box shrinks, but the scale changes too)', () => {
  render(<Modal isOpen onClose={jest.fn()} title="t"><p>x</p></Modal>);
  act(() => { vv.scale = 2; vv.height = 422; vv.dispatchEvent(new Event('resize')); });
  expect(layers().container.style.height).toBe('');
  act(() => { vv.scale = 1; vv.height = 844; vv.dispatchEvent(new Event('resize')); });
});
