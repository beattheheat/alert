
const axios = require("axios");
const crypto = require("crypto");

const WEATHER_API_KEY = process.env.WEATHER_API_KEY;
const ONESIGNAL_APP_ID = process.env.ONESIGNAL_APP_ID;
const ONESIGNAL_API_KEY = process.env.ONESIGNAL_API_KEY;
const CRON_SECRET = process.env.CRON_SECRET;

const HIGH_THRESHOLD = 90;

function getCentralDate(unixSeconds) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Chicago",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date(unixSeconds * 1000));

  const values = Object.fromEntries(
    parts.map(part => [part.type, part.value])
  );

  return `${values.year}-${values.month}-${values.day}`;
}

function formatCentralTime(unixSeconds) {
  return new Date(unixSeconds * 1000).toLocaleTimeString("en-US", {
    timeZone: "America/Chicago",
    hour: "numeric",
    minute: "2-digit"
  });
}

// Deterministic UUID v5: same logical daily notification = same key.
function dailyIdempotencyKey(date) {
  const namespace = Buffer.from(
    "6ba7b8109dad11d180b400c04fd430c8",
    "hex"
  );

  const hash = crypto.createHash("sha1")
    .update(Buffer.concat([
      namespace,
      Buffer.from(`project-beat-the-heat:${date}`)
    ]))
    .digest();

  hash[6] = (hash[6] & 0x0f) | 0x50;
  hash[8] = (hash[8] & 0x3f) | 0x80;

  const hex = hash.subarray(0, 16).toString("hex");

  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20)
  ].join("-");
}

module.exports = async function handler(req, res) {
  const startedAt = new Date();

  console.log("DAILY FORECAST RUN:", startedAt.toISOString());

  // Authenticate every request.
  if (
    !CRON_SECRET ||
    req.headers.authorization !== `Bearer ${CRON_SECRET}`
  ) {
    return res.status(401).json({
      success: false,
      error: "Unauthorized"
    });
  }

  if (req.method !== "GET") {
    return res.status(405).json({
      success: false,
      error: "Method not allowed"
    });
  }

  if (!WEATHER_API_KEY || !ONESIGNAL_APP_ID || !ONESIGNAL_API_KEY) {
    return res.status(500).json({
      success: false,
      error: "Missing environment variables"
    });
  }

  const dryRun = req.query.dryRun === "true";

  try {
    // Retrieve Pearland forecast.
    const weatherResponse = await axios.get(
      "https://api.openweathermap.org/data/2.5/forecast",
      {
        params: {
          q: "Pearland,US",
          appid: WEATHER_API_KEY,
          units: "imperial"
        },
        timeout: 20000
      }
    );

    const today = getCentralDate(Date.now() / 1000);

    const todaysEntries = weatherResponse.data.list.filter(
      entry => getCentralDate(entry.dt) === today
    );

    if (todaysEntries.length === 0) {
      console.log("No forecast entries found.");

      return res.status(200).json({
        success: true,
        message: "No forecast entries found.",
        date: today
      });
    }

    // Find today's maximum apparent temperature.
    const peak = todaysEntries.reduce((max, entry) =>
      entry.main.feels_like > max.main.feels_like ? entry : max
    );

    const peakHeatIndex = Math.round(peak.main.feels_like);
    const peakTime = formatCentralTime(peak.dt);

    const highEntries = todaysEntries.filter(
      entry => entry.main.feels_like > HIGH_THRESHOLD
    );

    let message =
      `Good morning! Today's heat index will peak at ${peakHeatIndex}°F in Pearland, expected around ${peakTime}.`;

    if (highEntries.length > 0) {
      const startTime = formatCentralTime(highEntries[0].dt);
      const endTime = formatCentralTime(
        highEntries[highEntries.length - 1].dt
      );

      message +=
        ` Heat index is expected to exceed ${HIGH_THRESHOLD}°F between ${startTime} and ${endTime}. Exercise elevated caution when outdoors during this time.`;
    }

    console.log("Forecast:", {
      date: today,
      peakHeatIndex,
      peakTime,
      dryRun
    });

    // Dry-run: calculate everything without sending a notification.
    if (dryRun) {
      return res.status(200).json({
        success: true,
        dryRun: true,
        date: today,
        peakHeatIndex,
        peakTime,
        highTemperaturePeriods: highEntries.length,
        notificationPreview: message,
        message: "Forecast calculated. No notification sent."
      });
    }

    // Stable key prevents duplicate daily notifications.
    const idempotencyKey = dailyIdempotencyKey(today);

    const notificationResponse = await axios.post(
      "https://onesignal.com/api/v1/notifications",
      {
        app_id: ONESIGNAL_APP_ID,
        idempotency_key: idempotencyKey,
        included_segments: ["All"],
        headings: {
          en: "Today's Heat Forecast"
        },
        contents: {
          en: message
        }
      },
      {
        headers: {
          Authorization: `Basic ${ONESIGNAL_API_KEY}`,
          "Content-Type": "application/json"
        },
        timeout: 30000
      }
    );

    console.log("Notification processed:", {
      date: today,
      onesignalId: notificationResponse.data.id
    });

    return res.status(200).json({
      success: true,
      date: today,
      peakHeatIndex,
      peakTime,
      onesignalId: notificationResponse.data.id,
      message: "Daily forecast notification processed."
    });

  } catch (error) {
    console.error("Daily forecast failed:", {
      message: error.message,
      response: error.response?.data
    });

    return res.status(500).json({
      success: false,
      error: "Daily forecast failed."
    });
  }
};
