SERVICES := gateway auth-service inference-engine metering-consumer admin-api migrate
CLUSTER  := mini-inference
NS       := mini-inference
# kind-smoke port-forwards to these local ports so it doesn't clash with Compose.
KIND_GW_PORT    ?= 18080
KIND_AUTH_PORT  ?= 18081
KIND_ADMIN_PORT ?= 18084

.PHONY: up down reset logs ps smoke psql redis-cli typecheck kind-up kind-load kind-deploy kind-smoke kind-down

up:
	docker compose up -d --build --wait

down:
	docker compose down

reset:
	docker compose down -v
	$(MAKE) up

logs:
	docker compose logs -f

ps:
	docker compose ps

smoke:
	npx tsx scripts/smoke.ts

psql:
	docker compose exec postgres psql -U lab inference

redis-cli:
	docker compose exec redis redis-cli

typecheck:
	npm run typecheck

kind-up:
	kind get clusters | grep -qx $(CLUSTER) || kind create cluster --config kind/cluster.yaml

kind-load:
	docker compose build
	for s in $(SERVICES); do kind load docker-image mini-inference/$$s:dev --name $(CLUSTER); done

kind-deploy:
	./scripts/gen-jwt-key.sh
	kubectl apply -k k8s
	kubectl -n $(NS) wait --for=condition=complete job/migrate --timeout=300s
	kubectl -n $(NS) wait --for=condition=available deployment --all --timeout=300s
	kubectl -n $(NS) get pods

kind-smoke:
	@set -e; \
	kubectl -n $(NS) port-forward svc/gateway $(KIND_GW_PORT):8080 >/dev/null 2>&1 & p1=$$!; \
	kubectl -n $(NS) port-forward svc/auth-service $(KIND_AUTH_PORT):8081 >/dev/null 2>&1 & p2=$$!; \
	kubectl -n $(NS) port-forward svc/admin-api $(KIND_ADMIN_PORT):8084 >/dev/null 2>&1 & p3=$$!; \
	trap "kill $$p1 $$p2 $$p3 2>/dev/null" EXIT; \
	sleep 3; \
	GATEWAY_URL=http://localhost:$(KIND_GW_PORT) AUTH_URL=http://localhost:$(KIND_AUTH_PORT) ADMIN_URL=http://localhost:$(KIND_ADMIN_PORT) npx tsx scripts/smoke.ts

kind-down:
	kind delete cluster --name $(CLUSTER)
