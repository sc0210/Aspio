'use client';

import { useState, useRef, useEffect, useLayoutEffect } from 'react';
import { createPortal } from 'react-dom';
import { CalendarIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { useTranslation } from 'react-i18next';
import { cn } from '@/utils/cn';
import { businessToday } from '@/lib/portfolio/businessDate';

/**
 * Every date in this picker is UTC midnight of the day it means (what
 * `new Date('YYYY-MM-DD')` gives), and is read back with `toISOString()`.
 * A `new Date()` at the local current time breaks that: before 08:00 in
 * Taipei its UTC day is yesterday.
 */
const businessTodayDate = (): Date => new Date(businessToday());

export interface DateRange {
    startDate: Date | null;
    endDate: Date | null;
}

interface DateRangePickerProps {
    value: DateRange;
    onChange: (range: DateRange) => void;
    minDate?: Date;
    maxDate?: Date;
    className?: string;
}

export const DateRangePicker = ({
    value,
    onChange,
    minDate,
    maxDate = businessTodayDate(),
    className,
}: DateRangePickerProps) => {
    const { t, i18n } = useTranslation(['portfolio', 'common']);
    const [isOpen, setIsOpen] = useState(false);
    const [tempRange, setTempRange] = useState<DateRange>(value);
    // Where the popover sits on screen. It renders into document.body so a
    // scrolling (and so clipping) parent such as the trend page's period row
    // cannot hide it.
    const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
    const containerRef = useRef<HTMLDivElement>(null);
    const triggerRef = useRef<HTMLButtonElement>(null);
    const popoverRef = useRef<HTMLDivElement>(null);

    const close = (returnFocus = false) => {
        setIsOpen(false);
        setPos(null);
        if (returnFocus) triggerRef.current?.focus();
    };

    const toggle = () => {
        if (isOpen) {
            close();
            return;
        }
        setTempRange(value);
        setIsOpen(true);
    };

    // Below the button, or above it when there is no room below; kept on screen.
    const place = () => {
        const r = containerRef.current?.getBoundingClientRect();
        const pop = popoverRef.current;
        if (!r || !pop) return;
        const { innerWidth: vw, innerHeight: vh } = window;
        const h = pop.offsetHeight;
        const top = r.bottom + 8 + h <= vh - 8 ? r.bottom + 8
            : r.top - 8 - h >= 8 ? r.top - 8 - h
            : Math.max(8, vh - h - 8);
        const left = Math.max(8, Math.min(r.left, vw - pop.offsetWidth - 8));
        setPos((prev) => (prev?.top === top && prev?.left === left ? prev : { top, left }));
    };

    // Measure once the popover is in the DOM, before paint.
    useLayoutEffect(() => {
        if (isOpen) place();
    }, [isOpen]);

    // Focus it once placed (a hidden element cannot take focus), so keyboard
    // users land inside it rather than at the end of the page. The container,
    // not the date input: focusing that on a tap opens the phone's date wheel.
    const placed = pos !== null;
    useEffect(() => {
        if (placed) popoverRef.current?.focus();
    }, [placed]);

    // While open: follow the button on scroll/resize, close on a click outside
    // or on Escape.
    useEffect(() => {
        if (!isOpen) return;
        const handleClickOutside = (event: MouseEvent) => {
            const t = event.target;
            if (t instanceof Node && !containerRef.current?.contains(t) && !popoverRef.current?.contains(t)) close();
        };
        const handleKey = (event: KeyboardEvent) => {
            if (event.key === 'Escape' && !event.defaultPrevented) close(true);
        };
        document.addEventListener('mousedown', handleClickOutside);
        document.addEventListener('keydown', handleKey);
        const handleScroll = (event: Event) => {
            if (!(event.target instanceof Node && popoverRef.current?.contains(event.target))) place();
        };
        window.addEventListener('scroll', handleScroll, true);
        window.addEventListener('resize', place);
        return () => {
            document.removeEventListener('mousedown', handleClickOutside);
            document.removeEventListener('keydown', handleKey);
            window.removeEventListener('scroll', handleScroll, true);
            window.removeEventListener('resize', place);
        };
    }, [isOpen]);

    const formatDate = (date: Date | null) => {
        if (!date) return '';
        return date.toLocaleDateString(i18n?.language?.startsWith('zh') ? 'zh-TW' : 'en-US', {
            year: 'numeric',
            month: 'short',
            day: 'numeric',
        });
    };

    const handleApply = () => {
        onChange(tempRange);
        close(true);
    };

    const handleClear = () => {
        const clearedRange = { startDate: null, endDate: null };
        setTempRange(clearedRange);
        onChange(clearedRange);
        close(true);
    };

    const formatDateForInput = (date: Date | null) => {
        if (!date) return '';
        return date.toISOString().split('T')[0];
    };

    const handleStartDateChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const newDate = e.target.value ? new Date(e.target.value) : null;
        setTempRange(prev => ({ ...prev, startDate: newDate }));
    };

    const handleEndDateChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const newDate = e.target.value ? new Date(e.target.value) : null;
        setTempRange(prev => ({ ...prev, endDate: newDate }));
    };

    const displayText = value.startDate && value.endDate
        ? `${formatDate(value.startDate)} - ${formatDate(value.endDate)}`
        : t('portfolio:dateRange.custom');

    return (
        <div ref={containerRef} className={cn('relative', className)}>
            <button
                ref={triggerRef}
                onClick={toggle}
                aria-expanded={isOpen}
                aria-haspopup="dialog"
                className={cn(
                    'flex items-center gap-2 px-3 py-2 text-xs font-semibold rounded-lg transition-all duration-200 min-h-[36px]',
                    'focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-gray-800',
                    isOpen || (value.startDate && value.endDate)
                        ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-white shadow-md border border-primary-500 dark:border-primary-400'
                        : 'bg-gray-100 dark:bg-gray-800/50 text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white hover:bg-gray-50 dark:hover:bg-gray-700/50 border border-gray-200 dark:border-gray-700'
                )}
                aria-label={t('portfolio:dateRange.openLabel')}
            >
                <CalendarIcon className="w-4 h-4" />
                <span className="whitespace-nowrap">{displayText}</span>
            </button>

            {isOpen && createPortal(
                <div
                    ref={popoverRef}
                    role="dialog"
                    aria-label={t('portfolio:dateRange.title')}
                    tabIndex={-1}
                    onKeyDown={(e) => {
                        // Tabbing out of the dialog (it sits at the end of the page)
                        // closes it and returns to the button, not to unrelated content.
                        if (e.key !== 'Tab') return;
                        const els = e.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), input');
                        const leaving = e.shiftKey
                            ? e.target === els[0] || e.target === e.currentTarget
                            : e.target === els[els.length - 1];
                        if (leaving) {
                            e.preventDefault();
                            close(true);
                        }
                    }}
                    style={pos ?? { top: 0, left: 0, visibility: 'hidden' }}
                    className="fixed z-50 outline-none bg-white dark:bg-gray-800 rounded-xl shadow-2xl border border-gray-200 dark:border-gray-700 p-4 w-[min(320px,calc(100vw-16px))] max-h-[calc(100dvh-16px)] overflow-y-auto animate-slide-down">
                    <div className="space-y-4">
                        <div className="flex items-center justify-between pb-3 border-b border-gray-200 dark:border-gray-700">
                            <h3 className="text-sm font-bold text-gray-900 dark:text-white">{t('portfolio:dateRange.title')}</h3>
                            <button
                                onClick={() => close(true)}
                                className="-my-2.5 -mr-3 flex min-h-[44px] min-w-[44px] items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 text-gray-500 dark:text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
                                aria-label={t('common:common.close')}
                            >
                                <XMarkIcon className="w-4 h-4" />
                            </button>
                        </div>

                        <div className="space-y-3">
                            <div>
                                <label htmlFor="daterangep-start-date" className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                                    {t('portfolio:dateRange.start')}
                                </label>
                                <input
                                    id="daterangep-start-date"
                                    type="date"
                                    value={formatDateForInput(tempRange.startDate)}
                                    onChange={handleStartDateChange}
                                    min={minDate ? formatDateForInput(minDate) : undefined}
                                    max={formatDateForInput(tempRange.endDate || maxDate)}
                                    className={cn(
                                        'w-full px-3 py-2 text-base sm:text-sm rounded-lg border border-gray-300 dark:border-gray-600',
                                        'bg-white dark:bg-gray-700 text-gray-900 dark:text-white',
                                        'focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:border-transparent',
                                        'transition-colors'
                                    )}
                                />
                            </div>

                            <div>
                                <label htmlFor="daterangep-end-date" className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5">
                                    {t('portfolio:dateRange.end')}
                                </label>
                                <input
                                    id="daterangep-end-date"
                                    type="date"
                                    value={formatDateForInput(tempRange.endDate)}
                                    onChange={handleEndDateChange}
                                    min={formatDateForInput(tempRange.startDate ?? minDate ?? null)}
                                    max={formatDateForInput(maxDate)}
                                    className={cn(
                                        'w-full px-3 py-2 text-base sm:text-sm rounded-lg border border-gray-300 dark:border-gray-600',
                                        'bg-white dark:bg-gray-700 text-gray-900 dark:text-white',
                                        'focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:border-transparent',
                                        'transition-colors'
                                    )}
                                />
                            </div>
                        </div>

                        <div className="flex gap-2 pt-3 border-t border-gray-200 dark:border-gray-700">
                            <button
                                onClick={handleClear}
                                className={cn(
                                    'flex-1 px-3 py-2 text-xs font-semibold rounded-lg',
                                    'text-gray-700 dark:text-gray-300 bg-gray-100 dark:bg-gray-700',
                                    'hover:bg-gray-200 dark:hover:bg-gray-600',
                                    'transition-colors'
                                )}
                            >
                                {t('portfolio:dateRange.clear')}
                            </button>
                            <button
                                onClick={handleApply}
                                disabled={!tempRange.startDate || !tempRange.endDate}
                                className={cn(
                                    'flex-1 px-3 py-2 text-xs font-semibold rounded-lg',
                                    'text-white bg-primary-700 hover:bg-primary-800',
                                    'disabled:opacity-50 disabled:cursor-not-allowed',
                                    'transition-colors'
                                )}
                            >
                                {t('portfolio:dateRange.apply')}
                            </button>
                        </div>

                        {/* Quick Select Options */}
                        <div className="pt-3 border-t border-gray-200 dark:border-gray-700">
                            <p className="text-xs font-semibold text-gray-500 dark:text-gray-400 mb-2">{t('portfolio:dateRange.quickSelect')}</p>
                            <div className="grid grid-cols-2 gap-2">
                                {[
                                    { label: t('portfolio:dateRange.lastDays', { count: 7 }), days: 7 },
                                    { label: t('portfolio:dateRange.lastDays', { count: 30 }), days: 30 },
                                    { label: t('portfolio:dateRange.lastDays', { count: 90 }), days: 90 },
                                    { label: t('portfolio:dateRange.lastMonths', { count: 6 }), days: 180 },
                                ].map(({ label, days }) => (
                                    <button
                                        key={days}
                                        onClick={() => {
                                            const end = businessTodayDate();
                                            const start = new Date(end);
                                            start.setUTCDate(start.getUTCDate() - days);
                                            setTempRange({ startDate: start, endDate: end });
                                        }}
                                        className={cn(
                                            'px-2 py-1.5 text-xs font-medium rounded-lg',
                                            'text-gray-700 dark:text-gray-300 bg-gray-50 dark:bg-gray-700/50',
                                            'hover:bg-gray-100 dark:hover:bg-gray-700',
                                            'transition-colors'
                                        )}
                                    >
                                        {label}
                                    </button>
                                ))}
                            </div>
                        </div>
                    </div>
                </div>,
                document.body,
            )}
        </div>
    );
};
