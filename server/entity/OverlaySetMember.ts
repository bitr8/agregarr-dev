import {
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { OverlaySet } from './OverlaySet';
import { OverlayTemplate } from './OverlayTemplate';

@Entity()
@Index(['setId', 'memberKey'], { unique: true })
export class OverlaySetMember {
  constructor(init?: Partial<OverlaySetMember>) {
    Object.assign(this, init);
  }

  @PrimaryGeneratedColumn()
  public id: number;

  @Column({ type: 'integer' })
  public setId: number;

  @ManyToOne(() => OverlaySet, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'setId' })
  public set?: OverlaySet;

  @Column({ type: 'varchar' })
  public memberKey: string;

  @Index({ unique: true })
  @Column({ type: 'integer', nullable: true })
  public templateId: number | null;

  @ManyToOne(() => OverlayTemplate, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'templateId' })
  public template?: OverlayTemplate | null;

  @Column({ type: 'varchar' })
  public basePayloadHash: string;

  @Column({ type: 'integer' })
  public stackOrder: number;

  @Column({ type: 'text' })
  public mediaTypes: string;

  @Column({ default: true })
  public defaultEnabled: boolean;

  @Column({ default: false })
  public retired: boolean;

  @Column({ type: 'integer' })
  public revisionAdded: number;

  public getMediaTypes(): ('movie' | 'show')[] {
    return JSON.parse(this.mediaTypes);
  }

  public setMediaTypes(types: ('movie' | 'show')[]): void {
    this.mediaTypes = JSON.stringify(types);
  }
}
