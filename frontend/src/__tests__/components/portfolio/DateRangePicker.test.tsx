import { render, screen, fireEvent } from '@testing-library/react';
import { DateRangePicker } from '@/components/portfolio/DateRangePicker';

describe('DateRangePicker', () => {
    const renderInScrollingRow = () =>
        render(
            <div data-testid="row" className="overflow-x-auto">
                <DateRangePicker value={{ startDate: null, endDate: null }} onChange={jest.fn()} />
            </div>,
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
});
