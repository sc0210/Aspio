/** 房價地圖: the score follows buying power, a region opens its details, 新竹 drills down. */
import { fireEvent, render, screen } from '@testing-library/react';
import { HousingPriceMap } from '@/components/housing/HousingPriceMap';

jest.mock('@/contexts/PrivacyContext', () => ({ usePrivacy: () => ({ isValueVisible: true }) }));
jest.mock('react-i18next', () => ({
  ...jest.requireActual('react-i18next'),
  useTranslation: () => ({
    t: (k: string, o?: Record<string, unknown> | string) =>
      typeof o === 'object' ? `${k}|${Object.entries(o).filter(([n]) => n !== 'defaultValue').map(([n, v]) => `${n}=${v}`).join(',')}` : k,
    i18n: { language: 'zh-TW' },
  }),
}));

it('unlocks the counties your buying power reaches and names the next one', () => {
  // 基隆市 615萬 and 花蓮縣 664萬 are under 7M; 屏東縣 674萬 is the next.
  render(<HousingPriceMap buyingPower={6_700_000} cashPct={33} />);
  expect(screen.getByText(/housing\.map\.score\|unlocked=2,total=21/)).toBeInTheDocument();
  expect(screen.getByText(/housing\.map\.next\|name=屏東縣/)).toBeInTheDocument();
  expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '2');
});

it('folds the list to the six around your buying power, and unfolds to all', () => {
  render(<HousingPriceMap buyingPower={6_700_000} cashPct={33} />);
  // 2 unlocked (基隆市, 花蓮縣) then the next four to unlock.
  const names = () => screen.getAllByRole('button', { pressed: false }).map((b) => b.textContent).filter((x) => /[市縣]/.test(x ?? ''));
  expect(names()).toHaveLength(6);
  expect(names()[0]).toMatch(/基隆市/);
  expect(names()[2]).toMatch(/屏東縣/);
  fireEvent.click(screen.getByRole('button', { name: /housing\.map\.showAll/ }));
  expect(names()).toHaveLength(22);
});

it('opens a region with its median, the cash it asks for, and how far off it is', () => {
  render(<HousingPriceMap buyingPower={6_700_000} cashPct={33} />);
  fireEvent.click(screen.getByRole('button', { name: /housing\.map\.showAll/ }));
  fireEvent.click(screen.getByRole('button', { name: /台北市/ }));
  expect(screen.getByRole('button', { name: /台北市/ })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByText('housing.map.median')).toBeInTheDocument();
  expect(screen.getByText(/housing\.map\.gap\|gap=/)).toBeInTheDocument();
});

it('drills into 新竹, where thin townships are listed but never unlocked', () => {
  render(<HousingPriceMap buyingPower={50_000_000} cashPct={33} />);
  fireEvent.click(screen.getByRole('button', { name: 'housing.map.view.hsinchu' }));
  fireEvent.click(screen.getByRole('button', { name: /housing\.map\.showAll/ }));
  // 9 townships with enough sales (新竹市 counted as one), all within 5000萬.
  expect(screen.getByText(/housing\.map\.score\|unlocked=9,total=9/)).toBeInTheDocument();
  expect(screen.getByText('housing.map.all')).toBeInTheDocument();
  const thin = screen.getByRole('button', { name: /峨眉鄉/ });
  expect(thin.querySelector('[aria-label="housing.map.locked"]')).not.toBeNull();
  // Opened, it says it isn't scored, not a negative distance to go.
  fireEvent.click(thin);
  expect(screen.getByText('housing.map.notScored')).toBeInTheDocument();
  expect(screen.queryByText(/housing\.map\.gap/)).toBeNull();
});

it('lists regions with no sales too, so a keyboard can reach them', () => {
  render(<HousingPriceMap buyingPower={6_700_000} cashPct={33} />);
  fireEvent.click(screen.getByRole('button', { name: /housing\.map\.showAll/ }));
  fireEvent.click(screen.getByRole('button', { name: /連江縣/ }));
  expect(screen.getByText('housing.map.noSales')).toBeInTheDocument();
});
