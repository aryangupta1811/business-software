import { useBranchScope } from '../branches/branch-scope-context';
import { buttonVariants } from '../components/ui/button-variants';
import { cn } from '../lib/cn';

/** The way to the page behind a number (08 #14) looks like a button. */
export const PAGE_LINK = cn(buttonVariants({ variant: 'secondary' }), 'self-start');

/**
 * For a link to a page with the branch picker: it opens on the branches the dashboard is showing.
 * On its own it would start at this counter's branch and show another number.
 */
export function useKeepBranch(): () => void {
  const scope = useBranchScope();
  return () => {
    if (scope.param !== undefined) scope.choose(scope.param);
  };
}
