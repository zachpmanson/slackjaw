.PHONY: dev build typecheck clean format test

dev:
	pnpm exec tsx watch app.ts

build:
	pnpm build

typecheck:
	pnpm exec tsc --noEmit

clean:
	rm -rf dist result

format:
	pnpm lint:fix

test:
	pnpm test
