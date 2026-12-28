import { useContext,useMemo } from 'react';
import { WorktreeCatalogContext } from './use-worktree-catalog';
import { useSidebarPreferences } from './use-sidebar-preferences';
import { graphReviewKey,graphReviews } from './git-graph-tools';
import { toggleMember } from './combined-diff';

export function useGraphReviews(root:string,base:string,hash:string){
 const catalog=useContext(WorktreeCatalogContext);
 const repository=catalog?.byPath.get(root)?.repository.path??root;
 const [progress,save]=useSidebarPreferences(graphReviewKey(repository,base,hash),graphReviews);
 const reviewed=useMemo(()=>new Set(progress.paths),[progress]);
 function toggle(path:string){return save(prev=>({paths:[...toggleMember(new Set(prev.paths),path)]}))}
 return {reviewed,toggle};
}
