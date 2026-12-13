import { Injectable } from '@nestjs/common';
import {
  type CatalogEntry,
  loadCatalogEntry,
  loadPolicyKept,
  type PolicyKept,
} from '../../catalog/catalog';
import { repoRoot } from '../../common/utils/repo-root';

/**
 * The launch catalogue's files (content/catalog), read as the seed reads
 * them: the image carries `content/` beside `dist/`. Tests point it at a
 * folder of their own (`CatalogFiles.at`).
 */
@Injectable()
export class CatalogFiles {
  root = repoRoot();

  static at(root: string): CatalogFiles {
    const files = new CatalogFiles();
    files.root = root;
    return files;
  }

  entry(slug: string): CatalogEntry | null {
    return loadCatalogEntry(this.root, slug);
  }

  /** What readers let stand in this quiz (content/bank/policy-kept.json). */
  kept(slug: string): PolicyKept[string] {
    return loadPolicyKept(this.root)[slug] ?? {};
  }
}
