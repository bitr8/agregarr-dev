import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

export type OverlaySetOrigin = 'authored' | 'imported';

@Entity()
export class OverlaySet {
  constructor(init?: Partial<OverlaySet>) {
    Object.assign(this, init);
  }

  @PrimaryGeneratedColumn()
  public id: number;

  @Column({ type: 'varchar', unique: true })
  public uuid: string;

  @Column()
  public name: string;

  @Column({ type: 'integer', default: 1 })
  public revision: number;

  @Column({ type: 'varchar' })
  public origin: OverlaySetOrigin;

  @Column({ type: 'varchar', nullable: true })
  public manifestHash: string | null;

  @CreateDateColumn()
  public createdAt: Date;

  @UpdateDateColumn()
  public updatedAt: Date;
}
