import { createSearchIndex } from './transcript-search-index';
import type { SearchRequest } from './transcript-search-rows';
const index=createSearchIndex(result=>self.postMessage(result,{transfer:[result.counts.buffer]}));
self.onmessage=({data}:MessageEvent<SearchRequest>)=>void index(data);
