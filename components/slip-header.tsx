import React from 'react';
import { format } from 'date-fns';
import { slipHeaderLines, type TerminalBirFields } from '@/lib/slip-header';

/** On-screen and browser-print form of an adjustment slip's heading. */
export function SlipHeader({ settings, terminal, date }: {
  settings: unknown;
  terminal: TerminalBirFields;
  date: Date;
}) {
  const [name, ...lines] = slipHeaderLines(settings, terminal);
  return (
    <div className="text-center mb-4">
      <div className="font-bold text-lg mb-1">{name}</div>
      {lines.map((line) => <div key={line}>{line}</div>)}
      <div className="text-[10px]">{format(date, 'PP p')}</div>
    </div>
  );
}
