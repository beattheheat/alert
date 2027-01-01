
const axios = require("axios");

const WEATHER_API_KEY = process.env.WEATHER_API_KEY;
const ONESIGNAL_APP_ID = process.env.ONESIGNAL_APP_ID;
const ONESIGNAL_API_KEY = process.env.ONESIGNAL_API_KEY;
const CRON_SECRET = process.env.CRON_SECRET;

function formatCentralTime(unixSeconds) {
  return new Date(unixSeconds * 1000).toLocaleTimeString("en-US", {
    timeZone: "America/Chicago",
    hour: "numeric",
    minute: "2-digit"
  });
}

function getCentralDate(unixSeconds) {
  return new Date(unixSeconds * 1000).toLocaleDateString("en-US", {
    timeZone: "America/Chicago"
  });
}

function isTodayInCentral(unixSeconds) {
  return getCentralDate(unixSeconds) ===
    getCentralDate(Date.now() / 1000);
}

module.exports = async function handler(req, res) {
  console.log("DAILY FORECAST RUN:", new Date().toISOString());

  // Only allow authenticated requests
  if (
    !CRON_SECRET ||
    req.headers.authorization !== `Bearer ${CRON_SECRET}`
  ) {
    return res.status(401).json({
      success: false,
      error: "Unauthorized"
    });
  }

  // Verify required environment variables
  if (!WEATHER_API_KEY || !ONESIGNAL_APP_ID || !ONESIGNAL_API_KEY) {
    return res.status(500).json({
      success: false,
      error: "Missing required environment variables"
    });
  }

  try {
    // Retrieve Pearland forecast
    const weatherResponse = await axios.get(
      "https://api.openweathermap.org/data/2.5/forecast",
      {
        params: {
          q: "Pearland,US",
          appid: WEATHER_API_KEY,
          units: "imperial"
        },
        timeout: 15000
      }
    );

    const todaysEntries = weatherResponse.data.list.filter(entry =>
      isTodayInCentral(entry.dt)
    );

    if (todaysEntries.length === 0) {
      console.log("No forecast entries found for today.");

      return res.status(200).json({
        success: true,
        message: "No forecast entries found for today."
      });
    }

    // Find today's maximum apparent temperature
    const peak = todaysEntries.reduce((max, entry) =>
      entry.main.feels_like > max.main.feels_like ? entry : max
    );

    const peakHeatIndex = Math.round(peak.main.feels_like);
    const peakTime = formatCentralTime(peak.dt);

    const HIGH_THRESHOLD = 90;

    const highEntries = todaysEntries.filter(
      entry => entry.main.feels_like > HIGH_THRESHOLD
    );

    // Construct notification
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

    console.log(
      `Today's peak heat index: ${peakHeatIndex}°F around ${peakTime}`
    );

    // Send OneSignal notification
    const notificationResponse = await axios.post(
      "https://onesignal.com/api/v1/notifications",
      {
        app_id: ONESIGNAL_APP_ID,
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
        timeout: 15000
      }
    );

    console.log("Notification sent successfully.");

    return res.status(200).json({
      success: true,
      peakHeatIndex,
      peakTime,
      notification: message,
      onesignalId: notificationResponse.data.id
    });

  } catch (error) {
    console.error(
      "Daily forecast failed:",
      error.response?.data || error.message
    );

    return res.status(500).json({
      success: false,
      error: "Daily forecast failed."
    });
  }
};
