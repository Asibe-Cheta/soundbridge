'use client';

/**
 * Six boxes for an authenticator code. Moves to the next box as you type, handles backspace, paste
 * and the phone's code autofill, and calls onComplete as soon as the 6th digit is in.
 * To clear it (e.g. after a wrong code), change `resetKey`.
 */
import { useEffect, useRef, useState } from 'react';
import { backspaceCode, CODE_LENGTH, completeCode, emptyCode, typeIntoCode } from '@/src/lib/admin-code-client';

export function CodeBoxes({
  onComplete,
  onChange,
  disabled = false,
  invalid = false,
  resetKey = 0,
  autoFocus = true,
}: {
  onComplete: (code: string) => void;
  onChange?: (code: string | null) => void;
  disabled?: boolean;
  invalid?: boolean;
  resetKey?: number;
  autoFocus?: boolean;
}) {
  const [digits, setDigits] = useState<string[]>(emptyCode);
  const boxes = useRef<Array<HTMLInputElement | null>>([]);

  useEffect(() => {
    setDigits(emptyCode());
    if (autoFocus) boxes.current[0]?.focus();
  }, [resetKey, autoFocus]);

  const apply = (next: { digits: string[]; focus: number }) => {
    setDigits(next.digits);
    boxes.current[next.focus]?.focus();
    boxes.current[next.focus]?.select();
    const code = completeCode(next.digits);
    onChange?.(code);
    if (code) onComplete(code);
  };

  return (
    <div className="flex justify-center gap-2" role="group" aria-label="6-digit code">
      {digits.map((digit, i) => (
        <input
          key={i}
          ref={(el) => {
            boxes.current[i] = el;
          }}
          value={digit}
          disabled={disabled}
          inputMode="numeric"
          autoComplete={i === 0 ? 'one-time-code' : 'off'}
          maxLength={i === 0 ? CODE_LENGTH : 1}
          aria-label={`Digit ${i + 1} of ${CODE_LENGTH}`}
          aria-invalid={invalid || undefined}
          onFocus={(e) => e.target.select()}
          onChange={(e) => apply(typeIntoCode(digits, i, e.target.value.replace(digit, '') || e.target.value))}
          onPaste={(e) => {
            e.preventDefault();
            apply(typeIntoCode(digits, i, e.clipboardData.getData('text')));
          }}
          onKeyDown={(e) => {
            if (e.key === 'Backspace') {
              e.preventDefault();
              apply(backspaceCode(digits, i));
            } else if (e.key === 'ArrowLeft' && i > 0) {
              e.preventDefault();
              boxes.current[i - 1]?.focus();
            } else if (e.key === 'ArrowRight' && i < CODE_LENGTH - 1) {
              e.preventDefault();
              boxes.current[i + 1]?.focus();
            }
          }}
          className={`h-12 w-10 rounded-lg border text-center font-mono text-xl font-semibold sm:h-14 sm:w-12 sm:text-2xl
            bg-white text-gray-900 dark:bg-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 disabled:opacity-60
            ${invalid ? 'border-red-500 focus:ring-red-500' : 'border-gray-300 focus:border-red-500 focus:ring-red-500/40 dark:border-gray-600'}`}
        />
      ))}
    </div>
  );
}
