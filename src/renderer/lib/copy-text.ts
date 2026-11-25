import { toast } from 'sonner';

/** Puts `text` on the clipboard and says so. The domain menus' Copy domain. */
export async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(`Copied ${text}`);
  } catch {
    toast.error('Couldn’t copy to the clipboard');
  }
}
