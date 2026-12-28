/** The same class names the platform revenue page uses, so the new sections match it exactly. */
export type AdminStyles = {
  dark: boolean;
  card: string;
  text: string;
  muted: string;
  border: string;
  rowBorder: string;
  headBg: string;
  footBg: string;
  input: string;
};

export function adminStyles(dark: boolean): AdminStyles {
  return {
    dark,
    card: dark ? 'bg-gray-800 border-gray-700' : 'bg-white border-gray-200',
    text: dark ? 'text-white' : 'text-gray-900',
    muted: dark ? 'text-gray-400' : 'text-gray-600',
    border: dark ? 'border-gray-700' : 'border-gray-200',
    rowBorder: dark ? 'border-t border-gray-700' : 'border-t border-gray-100',
    headBg: dark ? 'bg-gray-900/50' : 'bg-gray-50',
    footBg: dark ? 'bg-gray-900/80' : 'bg-gray-100',
    input: `px-3 py-2 rounded-lg border text-sm ${dark ? 'bg-gray-700 border-gray-600 text-white' : 'bg-white border-gray-300'}`,
  };
}

export const PRIMARY_BUTTON =
  'px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 text-sm flex items-center gap-2 disabled:opacity-50';
export const SECONDARY_BUTTON =
  'px-4 py-2 bg-gray-600 text-white rounded-lg hover:bg-gray-700 text-sm flex items-center gap-2 disabled:opacity-50';
export const SMALL_BUTTON = 'px-3 py-1 text-sm rounded bg-gray-600 text-white disabled:opacity-40';
