from kafka import KafkaConsumer
import json
import logging
import time
from config.settings import Settings

logger = logging.getLogger(__name__)


class KafkaConsumerService:
    """
    Generic Kafka consumer.
    Usage:
        consumer = KafkaConsumerService("pie.market.ticks")
        consumer.listen(callback)
    """

    def __init__(self, topic: str, group_id: str = None, from_start: bool = False):
        self.topic = topic
        self.group_id = group_id or Settings.KAFKA_CONSUMER_GROUP

        while True:
            try:
                self.consumer = KafkaConsumer(
                    topic,
                    bootstrap_servers=Settings.KAFKA_BOOTSTRAP_SERVERS,
                    group_id=self.group_id,
                    auto_offset_reset="earliest" if from_start else "latest",
                    enable_auto_commit=True,
                    max_poll_interval_ms=900_000,  # replaying months of candles takes a while
                    value_deserializer=lambda m: self._safe_deserialize(m),
                )
                break
            except Exception as e:
                # These run in background threads: giving up here would stop the feed for good.
                logger.error(f"❌ Kafka not ready for {topic}, trying again in 5 s: {e}")
                time.sleep(5)
        logger.info(f"📡 KafkaConsumer ready → topic={topic} group={self.group_id}")

    def _safe_deserialize(self, msg: bytes):
        try:
            return json.loads(msg.decode("utf-8"))
        except Exception:
            return msg.decode("utf-8", errors="replace")

    def listen(self, callback):
        logger.info(f"👂 Listening on {self.topic}...")
        for message in self.consumer:
            try:
                callback(message.value)
            except Exception as e:
                logger.error(f"❌ Callback error on {self.topic}: {e}")
