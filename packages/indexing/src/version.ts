/**
 * Version of everything that decides what is stored for a file's content: the grammars, the
 * extraction rules, the chunking and the limits. Raise it whenever one of them changes; every
 * snapshot is then indexed again, and stored results of other versions are never reused
 * (refinement A3).
 */
export const INDEXER_VERSION = 3;
