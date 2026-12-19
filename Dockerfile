FROM python:3.11-slim

WORKDIR /app

COPY ysp-live-v11.4.py /app/

# 云平台注入 PORT（Render / Cloud Run / HF Spaces 均支持），本地默认 8767
ENV PORT=8767
ENV PYTHONUNBUFFERED=1
EXPOSE 8767

# --no-4k      : 只走 BK 1080p 线路 + 分片中转，不启动 TV 设备协议（云端不需要）
# --no-engine  : 不启动 Web WASM 伴生引擎，省内存
# --cache-mb 64: 免费实例 512MB 内存，分片缓存调小
CMD ["sh", "-c", "python /app/ysp-live-v11.4.py ${PORT:-8767} --no-4k --no-engine --cache-mb 64"]
