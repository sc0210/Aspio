import { csvCell } from '@/utils/csvCell';
import { parseCsvNumber, parseCsvRows } from '@/utils/csvParse';

describe('parseCsvRows', () => {
  it('keeps commas, line breaks and doubled quotes inside a quoted field', () => {
    expect(parseCsvRows('a,"1,500","say ""hi""","two\nlines"\nb,2,,')).toEqual([
      ['a', '1,500', 'say "hi"', 'two\nlines'],
      ['b', '2', '', ''],
    ]);
  });

  it.each(['\n', '\r\n', '\r'])('ends a row at %j and drops blank lines', (eol) => {
    expect(parseCsvRows(['a,b', '', '  ', 'c,d', ''].join(eol))).toEqual([['a', 'b'], ['c', 'd']]);
  });

  it('reads a quote inside an unquoted field as text, not the start of a quoted one', () => {
    expect(parseCsvRows('6" pipe,10\nnext,20')).toEqual([['6" pipe', '10'], ['next', '20']]);
  });

  it('drops a BOM, also in front of a quoted header', () => {
    expect(parseCsvRows('﻿"Date",Type\n1,2')[0]).toEqual(['Date', 'Type']);
  });

  it('reads back what csvCell wrote', () => {
    const cells = ['a,b', 'say "hi"', 'x\ny', 'plain', ''];
    expect(parseCsvRows(cells.map(csvCell).join(','))).toEqual([cells]);
  });
});

describe('parseCsvNumber', () => {
  it.each([
    ['1500', 1500], ['1,500', 1500], ['1,234,567.89', 1234567.89], ['.5', 0.5], ['12.', 12],
    ['NT$61,500.00', 61500], ['$59.97', 59.97], ['-NT$9,921.48', -9921.48], ['-150', -150],
    ['1,500 TWD', 1500], ['1500元', 1500], ['1e-05', 0.00001], ['1.5E+05', 150000],
  ])('reads %j as %d', (text, expected) => {
    expect(parseCsvNumber(text)).toBe(expected);
  });

  it.each(['', 'abc', '1.500,00', '1,50', '1 500', '(150)', '1-2'])('refuses %j rather than guessing', (text) => {
    expect(parseCsvNumber(text)).toBeNaN();
  });
});
