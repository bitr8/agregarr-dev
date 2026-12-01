import type { OverlayArtworkTarget } from '@server/lib/overlays/overlayTargets';
import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

/**
 * Configuration for which overlay templates are enabled for a specific library
 */
export interface EnabledOverlay {
  templateId: number; // Reference to OverlayTemplate
  enabled: boolean; // Whether this overlay is active
  layerOrder: number; // Stacking order (0 = bottom, higher = top)
}

/**
 * Database entity for library-specific overlay configuration
 */
@Entity()
export class OverlayLibraryConfig {
  constructor(init?: Partial<OverlayLibraryConfig>) {
    Object.assign(this, init);
  }

  @PrimaryGeneratedColumn()
  public id: number;

  @Column({ unique: true })
  public libraryId: string; // Plex library key

  @Column()
  public libraryName: string; // Friendly name for display

  @Column()
  public mediaType: 'movie' | 'show';

  @Column({ type: 'simple-json' })
  public enabledOverlays: EnabledOverlay[];

  @Column({ type: 'simple-json', default: '["main"]' })
  public fullSyncTargets: OverlayArtworkTarget[];

  @Column({ type: 'simple-json', default: '["main"]' })
  public quickSyncTargets: OverlayArtworkTarget[];

  @Column({ type: 'varchar', nullable: true })
  public tmdbLanguage?: string; // ISO language code for TMDB poster metadata (e.g., 'en', 'fr', 'pt-BR')

  @Column({ type: 'boolean', default: false })
  public enableEpisodeScanning: boolean;

  // Show poster quality rollup counts only seasons Sonarr monitors.
  @Column({ type: 'boolean', default: false })
  public qualityMonitoredSeasonsOnly: boolean;

  // Default off keeps existing rows as they were; new configs are created with it on.
  @Column({ type: 'boolean', default: false })
  public requireAllSeasonsLeaving: boolean;

  // With requireAllSeasonsLeaving: date by the last child to leave (true) or the first (false).
  @Column({ type: 'boolean', default: true })
  public useLatestSeasonDate: boolean;

  @CreateDateColumn()
  public createdAt: Date;

  @UpdateDateColumn()
  public updatedAt: Date;
}
