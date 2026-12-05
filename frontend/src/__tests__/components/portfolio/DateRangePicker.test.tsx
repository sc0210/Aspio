import { render, screen, fireEvent } from '@testing-library/react';
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { DateRangePicker } from '@/components/portfolio/DateRangePicker';
import portfolio from '@/locales/en/portfolio.json';
import common from '@/locales/en/common.json';

// The real English bundle, so the queries below read what a user reads.
const i18n = i18next.createInstance();
i18n.use(initReactI18next).init({
    lng: 'en',
    ns: ['portfolio', 'common'],
    resources: { en: { portfolio, common } },
    interpolation: { escapeValue: false },
    react: { useSuspense: false },
});

describe('DateRangePicker', () => {
    const renderInScrollingRow = () =>
        render(
            <I18nextProvider i18n={i18n}>
                <div data-testid="row" className="overflow-x-auto">
                    <DateRangePicker value={{ startDate: null, endDate: null }} onChange={jest.fn()} />
                </div>
            </I18nextProvider>,
        );

    it('opens outside a scrolling parent, which would otherwise clip it', () => {
        renderInScrollingRow();
        fireEvent.click(screen.getByRole('button', { name: 'Select custom date range' }));

        const popover = screen.getByText('Select Date Range').closest('.fixed');
        expect(popover).not.toBeNull();
        expect(screen.getByTestId('row')).not.toContainElement(popover as HTMLElement);
    });

    it('stays open for clicks inside the popover and closes on a click outside', () => {
        renderInScrollingRow();
        fireEvent.click(screen.getByRole('button', { name: 'Select custom date range' }));

        fireEvent.mouseDown(screen.getByLabelText('Start Date'));
        expect(screen.getByText('Select Date Range')).toBeInTheDocument();

        fireEvent.mouseDown(document.body);
        expect(screen.queryByText('Select Date Range')).not.toBeInTheDocument();
    });

    it('focuses the popover on open, stays open on scroll, and Escape returns focus', () => {
        renderInScrollingRow();
        const trigger = screen.getByRole('button', { name: 'Select custom date range' });
        fireEvent.click(trigger);
        expect(screen.getByRole('dialog', { name: 'Select Date Range' })).toHaveFocus();

        fireEvent.scroll(window);
        expect(screen.getByText('Select Date Range')).toBeInTheDocument();

        fireEvent.keyDown(document, { key: 'Escape' });
        expect(screen.queryByText('Select Date Range')).not.toBeInTheDocument();
        expect(trigger).toHaveFocus();
    });

    it('reopens on the applied range, not a discarded draft', () => {
        renderInScrollingRow();
        const trigger = screen.getByRole('button', { name: 'Select custom date range' });
        fireEvent.click(trigger);
        fireEvent.change(screen.getByLabelText('Start Date'), { target: { value: '2026-01-05' } });
        fireEvent.click(screen.getByRole('button', { name: 'Close' }));

        fireEvent.click(trigger);
        expect(screen.getByLabelText('Start Date')).toHaveValue('');
    });

    it('closes and returns to the button when Tab leaves the dialog', () => {
        renderInScrollingRow();
        const trigger = screen.getByRole('button', { name: 'Select custom date range' });
        fireEvent.click(trigger);
        fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Tab', shiftKey: true });
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(trigger).toHaveFocus();

        fireEvent.click(trigger);
        fireEvent.keyDown(screen.getByRole('button', { name: 'Last 6 months' }), { key: 'Tab' });
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
});
