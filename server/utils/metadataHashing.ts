import type {
  ApplicationCondition,
  IconMapping,
  OverlayMappedIconElementProps,
  OverlayTemplateData,
  OverlayTileElementProps,
  OverlayVariableElementProps,
} from '@server/entity/OverlayTemplate';
import { colorScaleContextField } from '@server/lib/overlays/colorScaleField';
import { evaluateCondition } from '@server/lib/overlays/conditionEvaluator';
import { elementDrawFields } from '@server/lib/overlays/elementDrawFields';
import { OVERLAY_DATE_FIELDS } from '@server/lib/overlays/overlayDateFields';
import { createHash } from 'crypto';

/**
 * Calculate SHA-256 hash of any input object
 * Ensures deterministic serialization for consistent hashing
 * Uses a custom replacer to handle undefined values and ensure deterministic key ordering
 */
function calculateInputHash(input: unknown): string {
  // Custom replacer function for deterministic serialization
  const replacer = (_key: string, value: unknown) => {
    // Convert undefined to null so it's preserved in the hash
    if (value === undefined) {
      return null;
    }

    // For objects (but not arrays), sort keys for deterministic ordering
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      const sorted: Record<string, unknown> = {};
      const keys = Object.keys(value).sort();
      for (const key of keys) {
        sorted[key] = (value as Record<string, unknown>)[key];
      }
      return sorted;
    }

    return value;
  };

  const normalized = JSON.stringify(input, replacer);
  return createHash('sha256').update(normalized).digest('hex');
}

/**
 * Extract field names from application condition rules recursively
 */
export function extractFieldsFromCondition(
  condition:
    | {
        sections?: {
          rules?: { field?: string }[];
          sectionOperator?: string;
        }[];
      }
    | null
    | undefined
): Set<string> {
  const fields = new Set<string>();

  if (!condition || !condition.sections) {
    return fields;
  }

  for (const section of condition.sections) {
    if (section.rules) {
      for (const rule of section.rules) {
        if (rule.field) {
          fields.add(rule.field);
        }
      }
    }
  }

  return fields;
}

/**
 * Extract all context field names used by overlay templates
 * Examines both variable elements AND application conditions
 * This ensures hash changes when any field affecting overlay rendering changes
 */
export function extractUsedContextFields(
  templateDataArray: OverlayTemplateData[],
  applicationConditions?: (
    | {
        sections?: {
          rules?: { field?: string }[];
          sectionOperator?: string;
        }[];
      }
    | null
    | undefined
  )[]
): Set<string> {
  const usedFields = new Set<string>();

  // Extract fields from variable elements (for rendering)
  for (const templateData of templateDataArray) {
    for (const element of templateData.elements) {
      if (element.type === 'variable') {
        const props = element.properties as OverlayVariableElementProps;
        for (const segment of props.segments) {
          if (segment.type === 'variable' && segment.field) {
            usedFields.add(segment.field);
          }
        }
      }
      if (element.type === 'mapped-icon') {
        const props = element.properties as OverlayMappedIconElementProps;
        if (props.field) {
          usedFields.add(props.field);
        }
      }
      if (element.type === 'tile') {
        const props = element.properties as OverlayTileElementProps;
        if (props.colorScale?.field) {
          usedFields.add(colorScaleContextField(props.colorScale.field));
        }
      }
      if (element.condition) {
        const conditionFields = extractFieldsFromCondition(element.condition);
        for (const field of conditionFields) {
          usedFields.add(field);
        }
      }
    }
  }

  // Extract fields from application conditions (for template matching)
  // These fields affect WHICH templates apply, so they must be in the hash
  if (applicationConditions) {
    for (const condition of applicationConditions) {
      const conditionFields = extractFieldsFromCondition(condition);
      for (const field of conditionFields) {
        usedFields.add(field);
      }
    }
  }

  // Always include mediaType and isPlaceholder as they're fundamental to overlay rendering
  usedFields.add('mediaType');
  usedFields.add('isPlaceholder');

  return usedFields;
}

export const ALWAYS_HASHED_FIELDS = ['mediaType', 'isPlaceholder'];

export interface ElementVector {
  visible: boolean;
  fields?: Record<string, unknown>;
}

/**
 * Per template (sorted by id), per element in order: whether the element is
 * drawn (its condition, via the renderer's evaluator) and, only when drawn,
 * the raw values of the fields it draws. Hidden elements contribute no values.
 */
export function buildElementVectors(
  templates: { id: number; templateData: OverlayTemplateData }[],
  context: object
): ElementVector[][] {
  const ctx = context as Record<string, unknown>;
  return [...templates]
    .sort((a, b) => a.id - b.id)
    .map(({ templateData }) =>
      templateData.elements.flatMap((element): ElementVector[] => {
        const drawn = element.condition
          ? evaluateCondition(element.condition, context)
          : true;
        const fields = elementDrawFields(element);
        if (!drawn) return [{ visible: false }];
        if (fields === null) return [{ visible: true, fields: { ...ctx } }];
        if (!element.condition && fields.length === 0) return [];
        const values: Record<string, unknown> = {};
        for (const field of fields) values[field] = ctx[field];
        return [{ visible: true, fields: values }];
      })
    );
}

export function templatesReadContextField(
  templates: {
    getTemplateData(): OverlayTemplateData;
    getApplicationCondition(): ApplicationCondition | null | undefined;
  }[],
  field: string
): boolean {
  return extractUsedContextFields(
    templates.map((t) => t.getTemplateData()),
    templates.map((t) => t.getApplicationCondition())
  ).has(field);
}

/**
 * Extract the distinct context fields read by mapped-icon elements.
 * Used to scope which fields' effective icon mappings must enter the
 * overlay input hash (editing a mapping for a field no template uses
 * must not invalidate anything).
 */
export function extractMappedIconFields(
  templateDataArray: OverlayTemplateData[]
): Set<string> {
  const fields = new Set<string>();

  for (const templateData of templateDataArray) {
    for (const element of templateData.elements) {
      if (element.type === 'mapped-icon') {
        const props = element.properties as OverlayMappedIconElementProps;
        if (props.field) {
          fields.add(props.field);
        }
      }
    }
  }

  return fields;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortMappings(mappings: IconMapping[]): IconMapping[] {
  return [...mappings].sort(
    (a, b) =>
      compareStrings(a.value, b.value) || compareStrings(a.iconPath, b.iconPath)
  );
}

export function posterTemplateReadsField(
  templateData: unknown,
  field: string
): boolean {
  let data: unknown = templateData;
  if (typeof data === 'string') {
    try {
      data = JSON.parse(data);
    } catch {
      return false;
    }
  }
  const elements = (data as { elements?: unknown } | null)?.elements;
  if (!Array.isArray(elements)) return false;
  return elements.some((el) =>
    (
      (el as { condition?: { sections?: { rules?: { field?: string }[] }[] } })
        ?.condition?.sections ?? []
    ).some((section) => (section.rules ?? []).some((r) => r.field === field))
  );
}

export function posterTemplateReadsCollectionType(
  templateData: unknown
): boolean {
  return (
    posterTemplateReadsField(templateData, 'collectionType') ||
    posterTemplateReadsField(templateData, 'collectionSubtype')
  );
}

/**
 * Calculate hash for auto-generated poster inputs
 * Includes item IDs so poster regenerates when collection contents change
 * Includes template data so poster regenerates when template is modified
 */
export function calculatePosterInputHash(config: {
  templateId: number | null;
  templateData?: unknown; // Include template configuration for change detection
  itemIds: string[];
  collectionName?: string;
  mediaType?: string;
  collectionType?: string;
  collectionSubtype?: string;
  additionalContext?: Record<string, unknown>;
  personImageUrl?: string;
  itemCount?: number;
  conditionCollectionType?: string;
  conditionCollectionSubtype?: string;
}): string {
  return calculateInputHash({
    // Bump when render semantics change so affected posters regenerate once.
    // Scoped to subtype-carrying configs: only their output changed in v2.
    ...(config.collectionSubtype ? { posterRenderVersion: 2 } : {}),
    templateId: config.templateId,
    templateData: config.templateData, // Hash the actual template content
    itemIds: [...config.itemIds].sort(), // Ensure sorted for consistency
    collectionName: config.collectionName,
    mediaType: config.mediaType,
    collectionType: config.collectionType,
    collectionSubtype: config.collectionSubtype,
    additionalContext: config.additionalContext,
    personImageUrl: config.personImageUrl,
    ...(config.itemCount !== undefined ? { itemCount: config.itemCount } : {}),
    ...(config.conditionCollectionType !== undefined
      ? { conditionCollectionType: config.conditionCollectionType }
      : {}),
    ...(config.conditionCollectionSubtype !== undefined
      ? { conditionCollectionSubtype: config.conditionCollectionSubtype }
      : {}),
  });
}

/**
 * Calculate hash for wallpaper inputs (filename is sufficient)
 */
export function calculateWallpaperInputHash(filename: string): string {
  return createHash('sha256').update(filename).digest('hex');
}

/**
 * Calculate hash for theme inputs (filename is sufficient)
 */
export function calculateThemeInputHash(filename: string): string {
  return createHash('sha256').update(filename).digest('hex');
}

/**
 * Calculate hash for overlay inputs
 * Includes:
 * - Template IDs (which templates are applied)
 * - Template data (design: positions, colors, icon/image paths, etc.)
 * - Context fields actually used by the templates
 *
 * This ensures regeneration when:
 * - Different templates match
 * - Template design changes (including icon/image path changes)
 * - Context values change
 * - The effective icon mapping for a field a mapped-icon element reads changes
 *   (mappedIconMappings, optional — pass the merged mappings for exactly the
 *   fields matching mapped-icon elements use; omit when there are none so
 *   callers with no mapped-icon templates hash identically to before)
 */
const RENDER_EFFECTS_VERSION = 1;
const DATE_RENDER_VERSION = 1;

export function usesRenderEffects(templates: OverlayTemplateData[]): boolean {
  const faded = (opacity: number | undefined) =>
    opacity !== undefined && opacity < 100;
  return templates.some((t) =>
    t.elements.some((el) => {
      const p = el.properties as unknown as Record<string, unknown>;
      switch (el.type) {
        case 'svg':
        case 'mapped-icon':
          return faded(p.opacity as number | undefined) || !!p.grayscale;
        case 'raster':
          return faded(p.opacity as number | undefined);
        case 'tile': {
          const scale = p.colorScale as
            | { min: number; max: number }
            | undefined;
          return (
            Number(p.borderWidth ?? 0) > 0 ||
            (!!scale && !(scale.max > scale.min))
          );
        }
        default:
          return false;
      }
    })
  );
}

export function calculateOverlayInputHash(config: {
  templateIds: number[];
  templateData: OverlayTemplateData[];
  usedFields: Set<string>;
  context: Record<string, unknown>;
  mappedIconMappings?: Record<string, IconMapping[]>;
  renderOptions?: Record<string, unknown>;
  elementVectors?: ElementVector[][];
}): string {
  // Extract only the context fields that are actually used
  const relevantContext: Record<string, unknown> = {};
  for (const field of config.usedFields) {
    relevantContext[field] = config.context[field];
  }

  const input: Record<string, unknown> = {
    templateIds: [...config.templateIds].sort(), // Ensure sorted for consistency
    templateData: config.templateData, // Include template design (positions, colors, icon paths)
    context: relevantContext, // Only include fields actually used by templates
  };

  if (config.elementVectors) {
    input.elementVectors = config.elementVectors;
  }
  if (config.renderOptions) {
    input.renderOptions = config.renderOptions;
  }
  if (usesRenderEffects(config.templateData)) {
    input.renderEffectsVersion = RENDER_EFFECTS_VERSION;
  }
  const drawnFields = (config.elementVectors ?? []).flatMap((t) =>
    t.flatMap((v) => Object.keys(v.fields ?? {}))
  );
  if (
    [...config.usedFields, ...drawnFields].some((f) =>
      OVERLAY_DATE_FIELDS.includes(f)
    )
  ) {
    input.dateRender = {
      version: DATE_RENDER_VERSION,
      tz: process.env.TZ || 'UTC',
    };
  }
  if (config.mappedIconMappings) {
    const sorted: Record<string, IconMapping[]> = {};
    for (const field of Object.keys(config.mappedIconMappings)) {
      sorted[field] = sortMappings(config.mappedIconMappings[field]);
    }
    input.mappedIconMappings = sorted;
  }

  return calculateInputHash(input);
}
