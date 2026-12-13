import {
  CatalogEntry,
  catalogProblems,
  loadPolicyKept,
  PolicyKept,
} from '../src/catalog/catalog';
import { JsonSchemaService } from '../src/common/schema/json-schema.service';

/**
 * The checks the seed holds a catalogue quiz to, with what readers let stand
 * (content/bank/policy-kept.json). The seed and the deploy's verification use
 * the same ones, so both settle on the same document when admins changed
 * questions (`chooseSeedEntry`).
 */
export function catalogCheck(root: string) {
  const schema = new JsonSchemaService();
  const kept = loadPolicyKept(root);
  const check = (entry: CatalogEntry, keptHere: PolicyKept[string]) =>
    catalogProblems(
      entry,
      root,
      (doc) => schema.validate('quiz-document', doc),
      { kept: keptHere },
    );
  return { kept, check };
}
