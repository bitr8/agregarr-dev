import type {
  OverlayElement,
  OverlayMappedIconElementProps,
  OverlayTileElementProps,
  OverlayVariableElementProps,
} from '@server/entity/OverlayTemplate';
import { colorScaleContextField } from './colorScaleField';

/**
 * Context fields an element reads when drawing. `null` means the element type
 * is unknown, so callers must assume it can read any field.
 */
export function elementDrawFields(element: OverlayElement): string[] | null {
  switch (element.type) {
    case 'variable': {
      const props = element.properties as OverlayVariableElementProps;
      return props.segments.flatMap((s) =>
        s.type === 'variable' && s.field ? [s.field] : []
      );
    }
    case 'mapped-icon': {
      const props = element.properties as OverlayMappedIconElementProps;
      return props.field ? [props.field] : [];
    }
    case 'tile': {
      const props = element.properties as OverlayTileElementProps;
      return props.colorScale?.field
        ? [colorScaleContextField(props.colorScale.field)]
        : [];
    }
    case 'text':
    case 'raster':
    case 'svg':
      return [];
    default:
      return null;
  }
}
