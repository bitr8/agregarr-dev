import type PlexAPI from '@server/api/plexapi';
import { getSettings } from '@server/lib/settings';
import logger from '@server/logger';
import { extractContentAddressedPosterRef } from '@server/utils/posterUrlHelpers';
import type { PlexPosterMetadata } from './posterSelection';
import { selectPreferredPosterReference } from './posterSelection';

/**
 * PlexPosterManager - Handles Plex poster management operations
 * Manages poster upload, selection, locking, and URL retrieval for Plex items
 */
class PlexPosterManager {
  private plexApi: PlexAPI;

  constructor(plexApi: PlexAPI) {
    this.plexApi = plexApi;
  }

  /**
   * Get all available posters for a Plex item
   * @param ratingKey The rating key of the item (collection, movie, show, etc.)
   * @returns Array of available poster objects
   */
  public async getAvailablePosters(ratingKey: string): Promise<unknown[]> {
    try {
      const response = await this.plexApi['plexClient'].query(
        `/library/metadata/${ratingKey}/posters`
      );

      return response.MediaContainer?.Metadata || [];
    } catch (error) {
      logger.error(`Error getting available posters for ${ratingKey}`, {
        label: 'Plex API',
        error: error instanceof Error ? error.message : String(error),
        ratingKey,
      });
      return [];
    }
  }

  /**
   * Upload a poster from a URL
   * @param ratingKey The rating key of the item
   * @param url The URL of the image to upload
   */
  public async uploadPosterFromUrl(
    ratingKey: string,
    url: string
  ): Promise<void> {
    try {
      const key = `/library/metadata/${ratingKey}/posters?url=${encodeURIComponent(
        url
      )}`;
      await this.plexApi['safePostQuery'](key);
      this.plexApi.recordWrite('poster');

      logger.info(`Successfully uploaded poster from URL for ${ratingKey}`, {
        label: 'Plex API',
        ratingKey,
        url,
      });
    } catch (error) {
      logger.error(`Error uploading poster from URL for ${ratingKey}`, {
        label: 'Plex API',
        error: error instanceof Error ? error.message : String(error),
        ratingKey,
        url,
      });
      throw error;
    }
  }

  /**
   * Upload a poster from a local file path
   * @param ratingKey The rating key of the item
   * @param filepath The local file path to upload
   */
  public async uploadPosterFromFile(
    ratingKey: string,
    filepath: string
  ): Promise<void> {
    try {
      const fs = await import('fs');

      // Read the file data
      const fileData = await fs.promises.readFile(filepath);
      const key = `/library/metadata/${ratingKey}/posters`;

      // Use axios directly for file upload since plex-api may not handle binary data properly
      const axios = await import('axios');
      const settings = getSettings();
      const baseUrl = `${settings.plex.useSsl ? 'https' : 'http'}://${
        settings.plex.ip
      }:${settings.plex.port}`;

      await axios.default.post(`${baseUrl}${key}`, fileData, {
        headers: {
          'X-Plex-Token': this.plexApi['plexToken'],
          'Content-Type': 'application/octet-stream',
        },
        timeout: 30000,
      });
      this.plexApi.recordWrite('poster');

      logger.info(`Successfully uploaded poster from file for ${ratingKey}`, {
        label: 'Plex API',
        ratingKey,
        filepath,
      });
    } catch (error) {
      logger.error(`Error uploading poster from file for ${ratingKey}`, {
        label: 'Plex API',
        error: error instanceof Error ? error.message : String(error),
        ratingKey,
        filepath,
      });
      throw error;
    }
  }

  /**
   * Select an existing poster for an item
   * @param ratingKey The rating key of the item
   * @param posterRatingKey The rating key of the poster to select
   */
  public async selectPoster(
    ratingKey: string,
    posterRatingKey: string
  ): Promise<void> {
    try {
      const key = `/library/metadata/${ratingKey}/posters?url=${encodeURIComponent(
        posterRatingKey
      )}`;
      await this.plexApi['safePutQuery'](key);

      logger.info(`Successfully selected poster for ${ratingKey}`, {
        label: 'Plex API',
        ratingKey,
        posterRatingKey,
      });
    } catch (error) {
      logger.error(`Error selecting poster for ${ratingKey}`, {
        label: 'Plex API',
        error: error instanceof Error ? error.message : String(error),
        ratingKey,
        posterRatingKey,
      });
      throw error;
    }
  }

  /**
   * Lock the poster for an item (prevents auto-updates)
   * @param ratingKey The rating key of the item
   */
  public async lockPoster(ratingKey: string): Promise<void> {
    try {
      const params = { 'thumb.locked': '1' };
      const queryString = Object.entries(params)
        .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
        .join('&');

      const editUrl = `/library/metadata/${ratingKey}?${queryString}`;
      await this.plexApi['safePutQuery'](editUrl);

      logger.info(`Successfully locked poster for ${ratingKey}`, {
        label: 'Plex API',
        ratingKey,
      });
    } catch (error) {
      logger.error(`Error locking poster for ${ratingKey}`, {
        label: 'Plex API',
        error: error instanceof Error ? error.message : String(error),
        ratingKey,
      });
      throw error;
    }
  }

  /**
   * Unlock the poster for an item (allows auto-updates)
   * @param ratingKey The rating key of the item
   */
  public async unlockPoster(ratingKey: string): Promise<void> {
    try {
      const params = { 'thumb.locked': '0' };
      const queryString = Object.entries(params)
        .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
        .join('&');

      const editUrl = `/library/metadata/${ratingKey}?${queryString}`;
      await this.plexApi['safePutQuery'](editUrl);

      logger.info(`Successfully unlocked poster for ${ratingKey}`, {
        label: 'Plex API',
        ratingKey,
      });
    } catch (error) {
      logger.error(`Error unlocking poster for ${ratingKey}`, {
        label: 'Plex API',
        error: error instanceof Error ? error.message : String(error),
        ratingKey,
      });
      throw error;
    }
  }

  /**
   * Get current poster URL for a Plex item
   * @param ratingKey The rating key of the item
   * @param options.allowThumbFallback false for strict URL comparisons: the thumb URL changes with updatedAt
   * @param options.throwOnError true to throw a failed lookup instead of returning null
   * @returns The current poster URL or null if none
   */
  public async getCurrentPosterUrl(
    ratingKey: string,
    {
      allowThumbFallback = true,
      throwOnError = false,
    }: { allowThumbFallback?: boolean; throwOnError?: boolean } = {}
  ): Promise<string | null> {
    try {
      // Get all available posters to find the selected one
      const response = await this.plexApi['plexClient'].query(
        `/library/metadata/${ratingKey}/posters`
      );

      const posters = (response?.MediaContainer?.Metadata ||
        []) as PlexPosterMetadata[];

      // Find the currently selected poster
      const selectedPoster = posters.find(
        (poster) =>
          poster.selected === '1' ||
          poster.selected === 1 ||
          poster.selected === true
      );

      // Plex often shows an auto-picked poster with nothing selected (common for seasons)
      return this.getAuthenticatedImageUrl(
        selectedPoster?.thumb ||
          selectedPoster?.key ||
          (allowThumbFallback ? await this.getOwnThumb(ratingKey) : undefined)
      );
    } catch (error) {
      if (throwOnError) throw error;
      logger.error(`Error getting current poster for ${ratingKey}`, {
        label: 'Plex API',
        error: error instanceof Error ? error.message : String(error),
        ratingKey,
      });
      return null;
    }
  }

  /** Own thumb only: seasons can report the show's, collections a composite. */
  private async getOwnThumb(ratingKey: string): Promise<string | undefined> {
    const response = await this.plexApi['plexClient'].query(
      `/library/metadata/${ratingKey}`
    );
    const thumb: unknown = response?.MediaContainer?.Metadata?.[0]?.thumb;

    return typeof thumb === 'string' &&
      thumb.startsWith(`/library/metadata/${ratingKey}/thumb/`)
      ? thumb
      : undefined;
  }

  /**
   * Resolve the best base-poster reference for overlay downloads. Plex can
   * return a generic library-item thumb even when an uploaded Posterizarr
   * poster is selected, so consult the poster list directly.
   */
  public async getPreferredBasePosterUrl(
    ratingKey: string
  ): Promise<string | null> {
    try {
      const response = await this.plexApi['plexClient'].query(
        `/library/metadata/${ratingKey}/posters`
      );
      const posters = (response?.MediaContainer?.Metadata ||
        []) as PlexPosterMetadata[];

      return selectPreferredPosterReference(posters);
    } catch (error) {
      logger.warn(`Error resolving preferred base poster for ${ratingKey}`, {
        label: 'Plex API',
        error: error instanceof Error ? error.message : String(error),
        ratingKey,
      });
      return null;
    }
  }

  /**
   * Build a token-authenticated absolute URL for a Plex image path
   * (e.g. a season's thumb "/library/metadata/169733/thumb/1772480666").
   * Returns null for empty paths. Already-absolute http(s) URLs pass through.
   */
  public getAuthenticatedImageUrl(
    imagePath: string | undefined
  ): string | null {
    if (!imagePath) {
      return null;
    }
    if (imagePath.startsWith('http')) {
      return imagePath;
    }
    const settings = getSettings();
    const baseUrl = `${settings.plex.useSsl ? 'https' : 'http'}://${
      settings.plex.ip
    }:${settings.plex.port}`;
    const separator = imagePath.includes('?') ? '&' : '?';
    return `${baseUrl}${imagePath}${separator}X-Plex-Token=${this.plexApi['plexToken']}`;
  }

  /**
   * Get current art/wallpaper URL for a Plex item
   * @param ratingKey The rating key of the item
   * @returns The current art URL or null if none
   */
  public async getCurrentArtUrl(ratingKey: string): Promise<string | null> {
    try {
      const response = await this.plexApi['plexClient'].query(
        `/library/metadata/${ratingKey}`
      );

      const item = response?.MediaContainer?.Metadata?.[0];
      if (!item?.art) {
        return null;
      }

      // Return upload:// format for consistency
      if (item.art.startsWith('upload://')) {
        return item.art;
      }

      // Extract upload key from path like "/library/metadata/12345/art/67890"
      const match = item.art.match(/\/art\/(\d+)/);
      return match ? `upload://arts/${match[1]}` : item.art;
    } catch (error) {
      logger.error(`Error getting current art URL for ${ratingKey}`, {
        label: 'Plex API',
        error: error instanceof Error ? error.message : String(error),
        ratingKey,
      });
      return null;
    }
  }

  /**
   * Get current theme URL for a Plex item
   * @param ratingKey The rating key of the item
   * @returns The current theme URL or null if none
   */
  public async getCurrentThemeUrl(ratingKey: string): Promise<string | null> {
    try {
      const response = await this.plexApi['plexClient'].query(
        `/library/metadata/${ratingKey}`
      );

      const item = response?.MediaContainer?.Metadata?.[0];
      if (!item?.theme) {
        return null;
      }

      // Return upload:// format for consistency
      if (item.theme.startsWith('upload://')) {
        return item.theme;
      }

      // Extract upload key from path like "/library/metadata/12345/theme/67890"
      const match = item.theme.match(/\/theme\/(\d+)/);
      return match ? `upload://themes/${match[1]}` : item.theme;
    } catch (error) {
      logger.error(`Error getting current theme URL for ${ratingKey}`, {
        label: 'Plex API',
        error: error instanceof Error ? error.message : String(error),
        ratingKey,
      });
      return null;
    }
  }

  /**
   * Combined method for uploading and setting a poster (backwards compatibility)
   * @param collectionRatingKey The rating key of the collection
   * @param posterPath The local file path to upload
   */
  public async updateCollectionPoster(
    collectionRatingKey: string,
    posterPath: string
  ): Promise<void> {
    await this.uploadPosterFromFile(collectionRatingKey, posterPath);

    // Lock the poster to prevent Plex from overriding it
    await this.lockPoster(collectionRatingKey);
  }

  /**
   * Upload wallpaper/art from a local file path
   * @param ratingKey The rating key of the item
   * @param filepath The local file path to upload
   */
  public async uploadArtFromFile(
    ratingKey: string,
    filepath: string
  ): Promise<void> {
    try {
      const fs = await import('fs');

      // Read the file data
      const fileData = await fs.promises.readFile(filepath);
      const key = `/library/metadata/${ratingKey}/arts`;

      // Use axios directly for file upload
      const axios = await import('axios');
      const settings = getSettings();
      const baseUrl = `${settings.plex.useSsl ? 'https' : 'http'}://${
        settings.plex.ip
      }:${settings.plex.port}`;

      await axios.default.post(`${baseUrl}${key}`, fileData, {
        headers: {
          'X-Plex-Token': this.plexApi['plexToken'],
          'Content-Type': 'application/octet-stream',
        },
        timeout: 30000,
      });

      logger.info(`Successfully uploaded art from file for ${ratingKey}`, {
        label: 'Plex API',
        ratingKey,
        filepath,
      });
    } catch (error) {
      logger.error(`Error uploading art from file for ${ratingKey}`, {
        label: 'Plex API',
        error: error instanceof Error ? error.message : String(error),
        ratingKey,
        filepath,
      });
      throw error;
    }
  }

  /**
   * Lock the art for an item (prevents auto-updates)
   * @param ratingKey The rating key of the item
   */
  public async lockArt(ratingKey: string): Promise<void> {
    try {
      const params = { 'art.locked': '1' };
      const queryString = Object.entries(params)
        .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
        .join('&');

      const editUrl = `/library/metadata/${ratingKey}?${queryString}`;
      await this.plexApi['safePutQuery'](editUrl);

      logger.info(`Successfully locked art for ${ratingKey}`, {
        label: 'Plex API',
        ratingKey,
      });
    } catch (error) {
      logger.error(`Error locking art for ${ratingKey}`, {
        label: 'Plex API',
        error: error instanceof Error ? error.message : String(error),
        ratingKey,
      });
      throw error;
    }
  }

  /**
   * Upload theme music from a local file path
   * @param ratingKey The rating key of the item
   * @param filepath The local file path to upload
   */
  public async uploadThemeFromFile(
    ratingKey: string,
    filepath: string
  ): Promise<void> {
    try {
      const fs = await import('fs');

      // Read the file data
      const fileData = await fs.promises.readFile(filepath);
      const key = `/library/metadata/${ratingKey}/themes`;

      // Use axios directly for file upload
      const axios = await import('axios');
      const settings = getSettings();
      const baseUrl = `${settings.plex.useSsl ? 'https' : 'http'}://${
        settings.plex.ip
      }:${settings.plex.port}`;

      await axios.default.post(`${baseUrl}${key}`, fileData, {
        headers: {
          'X-Plex-Token': this.plexApi['plexToken'],
          'Content-Type': 'application/octet-stream',
        },
        timeout: 30000,
      });

      logger.info(`Successfully uploaded theme from file for ${ratingKey}`, {
        label: 'Plex API',
        ratingKey,
        filepath,
      });
    } catch (error) {
      logger.error(`Error uploading theme from file for ${ratingKey}`, {
        label: 'Plex API',
        error: error instanceof Error ? error.message : String(error),
        ratingKey,
        filepath,
      });
      throw error;
    }
  }

  /**
   * Lock the theme for an item (prevents auto-updates)
   * @param ratingKey The rating key of the item
   */
  public async lockTheme(ratingKey: string): Promise<void> {
    try {
      const params = { 'theme.locked': '1' };
      const queryString = Object.entries(params)
        .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
        .join('&');

      const editUrl = `/library/metadata/${ratingKey}?${queryString}`;
      await this.plexApi['safePutQuery'](editUrl);

      logger.info(`Successfully locked theme for ${ratingKey}`, {
        label: 'Plex API',
        ratingKey,
      });
    } catch (error) {
      logger.error(`Error locking theme for ${ratingKey}`, {
        label: 'Plex API',
        error: error instanceof Error ? error.message : String(error),
        ratingKey,
      });
      throw error;
    }
  }

  /**
   * Update collection summary/description
   * @param ratingKey The rating key of the item
   * @param summary The summary text to set
   */
  public async updateSummary(
    ratingKey: string,
    summary: string
  ): Promise<void> {
    try {
      const params = { summary: summary };
      const queryString = Object.entries(params)
        .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
        .join('&');

      const editUrl = `/library/metadata/${ratingKey}?${queryString}`;
      await this.plexApi['safePutQuery'](editUrl);

      logger.info(`Successfully updated summary for ${ratingKey}`, {
        label: 'Plex API',
        ratingKey,
      });
    } catch (error) {
      logger.error(`Error updating summary for ${ratingKey}`, {
        label: 'Plex API',
        error: error instanceof Error ? error.message : String(error),
        ratingKey,
      });
      throw error;
    }
  }

  /**
   * SHA-1 of the uploaded art or theme Plex has selected, or null when the
   * selection is not an upload. Plex names uploads by the SHA-1 of their bytes.
   */
  public async getSelectedUploadSha(
    ratingKey: string,
    kind: 'art' | 'theme'
  ): Promise<string | null> {
    const response = await this.plexApi['plexClient'].query(
      `/library/metadata/${ratingKey}/${kind === 'art' ? 'arts' : 'themes'}`
    );
    if (!response?.MediaContainer) {
      throw new Error(`Unreadable ${kind} list for ${ratingKey}`);
    }
    const selected = (
      response.MediaContainer.Metadata as
        | {
            selected?: string | number | boolean;
            ratingKey?: string;
            thumb?: string;
            key?: string;
          }[]
        | undefined
    )?.find(
      (m) => m.selected === true || m.selected === 1 || m.selected === '1'
    );
    const prefix = kind === 'art' ? 'upload://art/' : 'upload://themes/';
    for (const value of [selected?.ratingKey, selected?.thumb, selected?.key]) {
      const ref = extractContentAddressedPosterRef(value);
      if (ref?.startsWith(prefix)) {
        return ref.slice(prefix.length);
      }
    }
    return null;
  }

  /**
   * Remove the selected art or theme from an item
   */
  public async deleteArtwork(
    ratingKey: string,
    kind: 'art' | 'theme'
  ): Promise<void> {
    await this.plexApi['safeDeleteQuery'](
      `/library/metadata/${ratingKey}/${kind}`
    );
    logger.info(`Removed ${kind} from ${ratingKey}`, {
      label: 'Plex API',
      ratingKey,
    });
  }
}

export default PlexPosterManager;
