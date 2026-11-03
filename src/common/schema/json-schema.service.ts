import { Injectable } from '@nestjs/common';
import Ajv2020, { ValidateFunction } from 'ajv/dist/2020';
import addFormats from 'ajv-formats';
import { readFileSync } from 'fs';
import { resolve } from 'path';

export type SchemaName = 'quiz-document' | 'mode-rules' | 'room-settings';

/**
 * Compiles the JSON schemas in contracts/schemas once per process. The same
 * files are vendored by the mobile app, so a document that passes here passes
 * there too.
 */
@Injectable()
export class JsonSchemaService {
  private readonly ajv = new Ajv2020({ allErrors: true, strict: false });
  private readonly cache = new Map<SchemaName, ValidateFunction>();

  constructor() {
    addFormats(this.ajv);
  }

  private load(name: SchemaName): ValidateFunction {
    const cached = this.cache.get(name);
    if (cached) return cached;
    const file = resolve(
      __dirname,
      '../../../contracts/schemas',
      `${name}.schema.json`,
    );
    const schema = JSON.parse(readFileSync(file, 'utf8')) as object;
    const fn = this.ajv.compile(schema);
    this.cache.set(name, fn);
    return fn;
  }

  /** "path message" strings; empty when valid. */
  validate(name: SchemaName, data: unknown): string[] {
    const fn = this.load(name);
    if (fn(data)) return [];
    return (fn.errors ?? []).map(
      (e) => `${e.instancePath || '/'} ${e.message ?? 'invalid'}`,
    );
  }
}
