import logger from '@server/logger';
import { fileRouteLimiter } from '@server/middleware/rateLimit';
import { listFcFonts } from '@server/utils/fontFamilies';
import { Router } from 'express';
import path from 'path';
const fontsRoutes = Router();

interface FontInfo {
  family: string;
  availableWeights: string[];
  cssValue: string;
  fontUrl?: string;
}

/**
 * Get all available fonts in the system
 */
fontsRoutes.get('/', fileRouteLimiter, async (req, res) => {
  try {
    const fontMap = await listFcFonts();

    // Convert to final format with exact CSS values and font URLs
    const configFontsPath = path.join(process.cwd(), 'config', 'fonts');
    const fonts: FontInfo[] = [];

    for (const [family, filePath] of fontMap) {
      // Include fonts from system directory OR custom directory
      if (
        !filePath.startsWith('/usr/share/fonts/') &&
        !filePath.startsWith(configFontsPath)
      ) {
        continue;
      }

      // Store clean font name - quotes will be added during CSS/SVG generation when needed
      const cssValue = family;

      // Convert path to web URL
      let fontUrl: string;
      if (filePath.startsWith('/usr/share/fonts/')) {
        fontUrl = filePath.replace('/usr/share/fonts/', '/fonts/');
      } else if (filePath.startsWith(configFontsPath)) {
        fontUrl = filePath.replace(configFontsPath, '/custom-fonts');
      } else {
        continue;
      }

      fonts.push({
        family,
        availableWeights: ['Regular', 'Bold'], // Simplified - assume these are available
        cssValue,
        fontUrl, // Add font URL for preloading
      });
    }

    // Sort fonts alphabetically
    fonts.sort((a, b) => a.family.localeCompare(b.family));

    logger.info(`Found ${fonts.length} font families`);

    res.json({
      fonts,
      count: fonts.length,
    });
  } catch (error) {
    logger.error('Failed to get system fonts:', error);

    // Fallback to basic fonts if fc-list fails
    const fallbackFonts: FontInfo[] = [
      {
        family: 'Arial',
        availableWeights: ['Regular', 'Bold'],
        cssValue: 'Arial, sans-serif',
      },
      {
        family: 'Helvetica',
        availableWeights: ['Regular', 'Bold'],
        cssValue: 'Helvetica, sans-serif',
      },
      {
        family: 'Georgia',
        availableWeights: ['Regular', 'Bold'],
        cssValue: 'Georgia, serif',
      },
      {
        family: 'Times New Roman',
        availableWeights: ['Regular', 'Bold'],
        cssValue: "'Times New Roman', serif",
      },
      {
        family: 'Courier New',
        availableWeights: ['Regular', 'Bold'],
        cssValue: "'Courier New', monospace",
      },
    ];

    res.json({
      fonts: fallbackFonts,
      count: fallbackFonts.length,
    });
  }
});

export default fontsRoutes;
