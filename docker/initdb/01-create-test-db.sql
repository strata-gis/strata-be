-- Runs once on first container init (empty data dir).
-- Creates the dedicated integration-test database alongside the dev database `strata`.
-- Integration tests point DATABASE_URL at `strata_test` and apply migrations with `prisma migrate deploy`.
CREATE DATABASE strata_test;
