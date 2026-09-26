-- Data Hub and trees jobs can be cancelled by their owner.

ALTER TYPE "DataJobStatus" ADD VALUE 'CANCELLED';
