# Towercab in your own Grafana

Grafana can show the figures of Towercab's Observability tab. A collector on the same computer
(Prometheus or Grafana Alloy) reads them from Towercab, and Grafana reads the collector. Towercab itself
sends nothing and needs no Grafana sign-in.

Charts start on the day you connect the collector. Past items stay on the Observability tab.

## 1. Switch it on

Add this to your flow's `settings.yaml` (in version 2, to `workflow.yaml`), then run `tcb reload`:

```yaml
offer_metrics: true
```

The collector can now read numbers and the names of your flows, steps, approvals, agents, levels,
repositories, sources and the numbers your steps report. If it sends them on, for example to Grafana
Cloud, those names leave your computer. Titles of items, reasons, prompts and code are never in it.

Towercab writes a key to `run/metrics.key` in your flow's folder. Only you can read the file, and the
key can only read the figures. Delete the file to get a new key: Towercab writes it within seconds.

In the examples below, replace `/home/me/factory` with your flow's folder, and `7420` if you start
Towercab on another port.

## 2. Connect a collector

### Self-hosted Grafana, with Prometheus

Add this under `scrape_configs` in `prometheus.yml`, then restart Prometheus:

```yaml
scrape_configs:
  - job_name: towercab
    scrape_interval: 1m
    authorization:
      type: Bearer
      credentials_file: /home/me/factory/run/metrics.key
    static_configs:
      - targets: ["127.0.0.1:7420"]
```

In Grafana, add that Prometheus as a data source if it is not there yet.

### Grafana Cloud, with Alloy

Grafana Cloud cannot reach your computer, so Grafana Alloy runs on it, reads Towercab and sends the
figures on. Your Cloud portal shows the address and user name under Prometheus, and makes a token that
may write metrics. Save the token in a file that only you can read, and use this as `config.alloy`:

```alloy
prometheus.scrape "towercab" {
  targets         = [{"__address__" = "127.0.0.1:7420"}]
  job_name        = "towercab"
  scrape_interval = "1m"

  authorization {
    type             = "Bearer"
    credentials_file = "/home/me/factory/run/metrics.key"
  }

  forward_to = [prometheus.remote_write.cloud.receiver]
}

prometheus.remote_write "cloud" {
  endpoint {
    url = "https://<your Prometheus address>/api/prom/push"

    basic_auth {
      username      = "<your user name, a number>"
      password_file = "/home/me/.config/grafana-cloud-token"
    }
  }
}
```

### When the collector runs as another user

A collector installed as a system service has its own user, which cannot read your key. Do not open the
file to everyone: Towercab closes it again. Let systemd hand the key over instead, with
`sudo systemctl edit prometheus` (or `alloy`):

```ini
[Service]
LoadCredential=towercab:/home/me/factory/run/metrics.key
```

Then use `/run/credentials/prometheus.service/towercab` (or `alloy.service`) as the `credentials_file`,
and restart the service, also after you make a new key.

### When the collector runs in a container

Towercab answers on `127.0.0.1` only, so give the container your computer's own network, and your own
user so that it can read the key (Linux). It also needs a data folder that is yours:

```sh
mkdir -p prometheus-data
docker run --network host --user "$(id -u):$(id -g)" \
  -v ./prometheus-data:/prometheus \
  -v /home/me/factory/run/metrics.key:/etc/towercab.key:ro \
  -v ./prometheus.yml:/etc/prometheus/prometheus.yml:ro \
  prom/prometheus
```

Use `/etc/towercab.key` as the `credentials_file`. After you make a new key, restart the container.

## 3. Import the dashboard

In Grafana, choose Dashboards, New, Import, and upload [`towercab.json`](towercab.json). Then pick
your Prometheus data source at the top of the dashboard.

Counts and shares follow Grafana's time picker. Usual times, averages and medians cannot be worked out
again by Grafana, so Towercab offers them ready-made for the last 30 days, and their titles say so. They
follow the Flow filter, not Level or Repository.

What stays in Towercab: the flow diagram, the bottleneck and why, the reasons work was sent back, one line per
running agent, the items behind a point, and the marks for a changed flow.

## If a chart stays empty

- Prometheus lists what it reads under Status, Target health. "401" means the key does not match the
  file. "404" means that `offer_metrics` is not switched on, or the flow was not reloaded.
- "Connection refused" means that Towercab is not running, or runs on another port.
- A count needs at least two readings, so wait a few minutes.
- A figure that Towercab does not have yet is not offered. The Observability tab says what is missing.
- "Series left out" above 0 means that Towercab reached its limit of 5,000 series, so some figures are missing.

[specs/metrics.md](../../specs/metrics.md) (MET-80 to MET-85) lists the names and labels, for charts of your own.
