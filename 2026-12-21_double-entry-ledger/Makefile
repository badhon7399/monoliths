.PHONY: up down infra migrate dev build test test-unit test-integration test-concurrency lint-arch bench clean

up:
	docker compose up -d --build

infra:
	docker compose up -d postgres redis

down:
	docker compose down -v

migrate:
	npm run migrate

dev:
	npm run dev

build:
	npm run build

typecheck:
	npm run typecheck

lint-arch:
	npm run lint:arch

test:
	npm test

test-unit:
	npm run test:unit

test-integration:
	npm run test:integration

test-concurrency:
	npm run test:concurrency

bench:
	k6 run k6/load-test.js

clean:
	rm -rf dist
