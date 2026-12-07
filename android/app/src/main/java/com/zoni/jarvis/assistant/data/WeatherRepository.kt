package com.zoni.jarvis.assistant.data

import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import kotlin.math.roundToInt

data class WeatherDaySummary(
    val date: String,
    val weatherCode: Int,
    val conditionEn: String,
    val conditionBn: String,
    val conditionHi: String,
    val tempMaxC: Double,
    val tempMinC: Double,
    val rainProbabilityPct: Int,
    val windMaxKmh: Double
)

data class LiveWeatherSnapshot(
    val locationName: String,
    val latitude: Double,
    val longitude: Double,
    val fetchedAtMs: Long,
    val currentTempC: Double,
    val apparentTempC: Double,
    val humidityPct: Int,
    val windSpeedKmh: Double,
    val rainProbabilityPct: Int,
    val weatherCode: Int,
    val conditionEn: String,
    val conditionBn: String,
    val conditionHi: String,
    val daily: List<WeatherDaySummary>,
    val alerts: List<String>
) {
    fun toJson(): String {
        val dailyArr = JSONArray()
        daily.forEach { d ->
            dailyArr.put(
                JSONObject()
                    .put("date", d.date)
                    .put("weatherCode", d.weatherCode)
                    .put("conditionEn", d.conditionEn)
                    .put("conditionBn", d.conditionBn)
                    .put("conditionHi", d.conditionHi)
                    .put("tempMaxC", d.tempMaxC)
                    .put("tempMinC", d.tempMinC)
                    .put("rainProbabilityPct", d.rainProbabilityPct)
                    .put("windMaxKmh", d.windMaxKmh)
            )
        }
        val alertsArr = JSONArray()
        alerts.forEach { alertsArr.put(it) }
        return JSONObject()
            .put("locationName", locationName)
            .put("latitude", latitude)
            .put("longitude", longitude)
            .put("fetchedAtMs", fetchedAtMs)
            .put("source", "open-meteo")
            .put("currentTempC", currentTempC)
            .put("apparentTempC", apparentTempC)
            .put("humidityPct", humidityPct)
            .put("windSpeedKmh", windSpeedKmh)
            .put("rainProbabilityPct", rainProbabilityPct)
            .put("weatherCode", weatherCode)
            .put("conditionEn", conditionEn)
            .put("conditionBn", conditionBn)
            .put("conditionHi", conditionHi)
            .put("daily", dailyArr)
            .put("alerts", alertsArr)
            .toString()
    }
}

sealed class WeatherFetchResult {
    data class Success(val snapshot: LiveWeatherSnapshot, val spokenSummary: String) : WeatherFetchResult()
    data class Error(val message: String, val errorCode: String) : WeatherFetchResult()
}

/**
 * Real-time Live Weather Repository for Android using Open-Meteo (strict allowlisted HTTPS hosts).
 * Never fabricates forecasts — reports honest network/location errors when unavailable.
 */
object WeatherRepository {

    private const val GEOCODE_HOST = "geocoding-api.open-meteo.com"
    private const val FORECAST_HOST = "api.open-meteo.com"

    fun decodeWmoCode(code: Int): Triple<String, String, String> = when (code) {
        0 -> Triple("Clear sky", "পরিষ্কার আকাশ", "साफ़ आसमान")
        1 -> Triple("Mainly clear", "প্রধানত পরিষ্কার", "मुख्यतः साफ़")
        2 -> Triple("Partly cloudy", "আংশিক মেঘলা", "आंशिक रूप से बादल")
        3 -> Triple("Overcast", "মেঘাচ্ছন্ন", "घने बादल")
        45, 48 -> Triple("Foggy", "কুয়াশাচ্ছন্ন", "कोहरा")
        51, 53, 55 -> Triple("Drizzle", "গুঁড়ি গুঁড়ি বৃষ্টি", "बूंदाबांदी")
        61, 63 -> Triple("Rain", "বৃষ্টি", "बारिश")
        65 -> Triple("Heavy rain", "ভারী বৃষ্টি", "भारी बारिश")
        71, 73, 75, 77 -> Triple("Snowfall", "তুষারপাত", "बर्फबारी")
        80, 81 -> Triple("Rain showers", "বৃষ্টির ঝাপটা", "बौछारें")
        82 -> Triple("Heavy showers", "প্রবল বৃষ্টিপাত", "तेज़ बौछारें")
        95 -> Triple("Thunderstorm", "বজ্রসহ ঝড়বৃষ্টি", "आंधी-तूफान")
        96, 99 -> Triple("Thunderstorm with hail", "শিলাবৃষ্টিসহ বজ্রঝড়", "ओलों के साथ तूफान")
        else -> Triple("Cloudy", "মেঘলা", "बादल")
    }

    fun detectAlerts(currentCode: Int, windKmh: Double, tempC: Double, today: WeatherDaySummary?, lang: String): List<String> {
        val alerts = mutableListOf<String>()
        val isBn = lang.lowercase().startsWith("bn")
        val isHi = lang.lowercase().startsWith("hi")
        if (currentCode >= 95 || (today != null && today.weatherCode >= 95)) {
            alerts.add(
                when {
                    isBn -> "বজ্রঝড়ের সতর্কতা: আজ বজ্রপাত ও ঝড়বৃষ্টির সম্ভাবনা রয়েছে।"
                    isHi -> "तूफान अलर्ट: आज आंधी और बिजली की संभावना है।"
                    else -> "Thunderstorm Alert: Severe storm activity forecasted today."
                }
            )
        }
        if (windKmh >= 45.0 || (today != null && today.windMaxKmh >= 50.0)) {
            alerts.add(
                when {
                    isBn -> "দমকা হাওয়ার সতর্কতা।"
                    isHi -> "तेज़ हवा की चेतावनी।"
                    else -> "High Wind Alert."
                }
            )
        }
        if (tempC >= 40.0 || (today != null && today.tempMaxC >= 41.0)) {
            alerts.add(
                when {
                    isBn -> "তীব্র তাপপ্রবাহ সতর্কতা।"
                    isHi -> "तेज़ गर्मी/लू अलर्ट।"
                    else -> "Extreme Heat Alert."
                }
            )
        }
        return alerts
    }

    fun formatSpokenSummary(snapshot: LiveWeatherSnapshot, scope: String, languageCode: String = "bn-BD"): String {
        val isBn = languageCode.lowercase().startsWith("bn")
        val isHi = languageCode.lowercase().startsWith("hi")
        val today = snapshot.daily.firstOrNull()
        val tomorrow = snapshot.daily.getOrNull(1)
        val temp = snapshot.currentTempC.roundToInt()
        val rainPct = maxOf(snapshot.rainProbabilityPct, today?.rainProbabilityPct ?: 0)
        val alertText = snapshot.alerts.firstOrNull()?.let { " $it" }.orEmpty()

        return when (scope.lowercase()) {
            "temperature" -> {
                val maxT = today?.tempMaxC?.roundToInt() ?: temp
                val minT = today?.tempMinC?.roundToInt() ?: temp
                when {
                    isBn -> "${snapshot.locationName}-এ এখন তাপমাত্রা ${temp}°C (আজ সর্বোচ্চ ${maxT}°C, সর্বনিম্ন ${minT}°C)।"
                    isHi -> "${snapshot.locationName} में अभी तापमान ${temp}°C है (अधिकतम ${maxT}°C, न्यूनतम ${minT}°C)।"
                    else -> "Temperature in ${snapshot.locationName} is ${temp}°C (high ${maxT}°C, low ${minT}°C)."
                }
            }
            "umbrella", "rain" -> {
                val rainy = rainPct >= 40 || snapshot.weatherCode in setOf(51, 53, 55, 61, 63, 65, 80, 81, 82, 95, 96, 99)
                when {
                    isBn && rainy -> "হ্যাঁ, ছাতা নিয়ে বের হন। ${snapshot.locationName}-এ বৃষ্টির সম্ভাবনা ${rainPct}%।$alertText"
                    isBn -> "সম্ভবত ছাতা লাগবে না। ${snapshot.locationName}-এ বৃষ্টির সম্ভাবনা মাত্র ${rainPct}%।"
                    isHi && rainy -> "हाँ, छाता साथ लें। बारिश की संभावना ${rainPct}% है।$alertText"
                    isHi -> "शायद छाते की ज़रूरत नहीं है। बारिश की संभावना ${rainPct}% है।"
                    rainy -> "Yes, take an umbrella. Rain chance in ${snapshot.locationName} is ${rainPct}%.$alertText"
                    else -> "No umbrella needed. Rain chance in ${snapshot.locationName} is ${rainPct}%."
                }
            }
            "tomorrow" -> {
                if (tomorrow == null) {
                    if (isBn) "আগামীকালের আবহাওয়ার তথ্য পাওয়া যায়নি।" else "Tomorrow's forecast is unavailable."
                } else {
                    val minT = tomorrow.tempMinC.roundToInt()
                    val maxT = tomorrow.tempMaxC.roundToInt()
                    when {
                        isBn -> "আগামীকাল ${snapshot.locationName}-এ ${tomorrow.conditionBn}, তাপমাত্রা ${minT}°C থেকে ${maxT}°C, বৃষ্টির সম্ভাবনা ${tomorrow.rainProbabilityPct}%।"
                        isHi -> "कल ${snapshot.locationName} में ${tomorrow.conditionHi}, तापमान ${minT}°C से ${maxT}°C, बारिश की संभावना ${tomorrow.rainProbabilityPct}%।"
                        else -> "Tomorrow in ${snapshot.locationName}: ${tomorrow.conditionEn}, ${minT}°C to ${maxT}°C, rain chance ${tomorrow.rainProbabilityPct}%."
                    }
                }
            }
            "seven_days", "week" -> {
                val days = snapshot.daily.take(7)
                if (days.isEmpty()) {
                    if (isBn) "৭ দিনের আবহাওয়ার তথ্য পাওয়া যায়নি।" else "7-day forecast is unavailable."
                } else {
                    val maxW = days.maxOf { it.tempMaxC }.roundToInt()
                    val minW = days.minOf { it.tempMinC }.roundToInt()
                    val rainyDays = days.count { it.rainProbabilityPct >= 45 }
                    when {
                        isBn -> "${snapshot.locationName}-এর আগামী ৭ দিনের আবহাওয়া: তাপমাত্রা ${minW}°C থেকে ${maxW}°C, ${rainyDays} দিন বৃষ্টির সম্ভাবনা।$alertText"
                        isHi -> "${snapshot.locationName} का 7 दिन का मौसम: तापमान ${minW}°C से ${maxW}°C, ${rainyDays} दिन बारिश की संभावना।$alertText"
                        else -> "7-day forecast for ${snapshot.locationName}: ${minW}°C to ${maxW}°C, rain likely on $rainyDays day(s).$alertText"
                    }
                }
            }
            else -> when {
                isBn -> "${snapshot.locationName}-এ এখন ${temp}°C, ${snapshot.conditionBn}। বৃষ্টির সম্ভাবনা ${rainPct}%, আর্দ্রতা ${snapshot.humidityPct}%।$alertText"
                isHi -> "${snapshot.locationName} में अभी ${temp}°C, ${snapshot.conditionHi} है। बारिश ${rainPct}%, नमी ${snapshot.humidityPct}%।$alertText"
                else -> "${snapshot.locationName}: ${temp}°C, ${snapshot.conditionEn}. Rain chance ${rainPct}%, humidity ${snapshot.humidityPct}%.$alertText"
            }
        }
    }

    /**
     * Fetches real-time weather from Open-Meteo synchronously (call on Dispatchers.IO).
     */
    fun fetchLiveWeatherBlocking(
        city: String? = null,
        latitude: Double? = null,
        longitude: Double? = null,
        scope: String = "today",
        languageCode: String = "bn-BD"
    ): WeatherFetchResult {
        return try {
            var lat = latitude
            var lon = longitude
            var resolvedName = city?.trim().orEmpty()

            if ((lat == null || lon == null) && resolvedName.isNotEmpty()) {
                val encodedCity = URLEncoder.encode(resolvedName, "UTF-8")
                val geoUrl = URL("https://$GEOCODE_HOST/v1/search?name=$encodedCity&count=1&language=en&format=json")
                val geoJson = httpGetJson(geoUrl)
                    ?: return WeatherFetchResult.Error("Could not reach weather geocoding service.", "network_error")
                val results = geoJson.optJSONArray("results")
                val first = results?.optJSONObject(0)
                    ?: return WeatherFetchResult.Error("Location \"$resolvedName\" was not found.", "city_not_found")
                lat = first.optDouble("latitude")
                lon = first.optDouble("longitude")
                val name = first.optString("name", resolvedName)
                val country = first.optString("country", "")
                resolvedName = if (country.isNotBlank()) "$name, $country" else name
            }

            if (lat == null || lon == null || lat.isNaN() || lon.isNaN()) {
                return WeatherFetchResult.Error(
                    "Location permission or city name is required to fetch live weather.",
                    "location_missing"
                )
            }
            if (resolvedName.isBlank()) {
                resolvedName = "Current Location"
            }

            val forecastUrl = URL(
                "https://$FORECAST_HOST/v1/forecast?latitude=$lat&longitude=$lon" +
                    "&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m" +
                    "&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,wind_speed_10m_max" +
                    "&forecast_days=7&timezone=auto"
            )
            val data = httpGetJson(forecastUrl)
                ?: return WeatherFetchResult.Error("Live weather service is currently unreachable.", "network_error")

            val cur = data.optJSONObject("current")
                ?: return WeatherFetchResult.Error("Weather API returned incomplete current data.", "parse_error")
            val curTemp = cur.optDouble("temperature_2m", 0.0)
            val apparent = cur.optDouble("apparent_temperature", curTemp)
            val humidity = cur.optInt("relative_humidity_2m", 0)
            val wind = cur.optDouble("wind_speed_10m", 0.0)
            val curCode = cur.optInt("weather_code", 0)
            val (cEn, cBn, cHi) = decodeWmoCode(curCode)

            val dailyObj = data.optJSONObject("daily")
            val dates = dailyObj?.optJSONArray("time")
            val codes = dailyObj?.optJSONArray("weather_code")
            val maxTemps = dailyObj?.optJSONArray("temperature_2m_max")
            val minTemps = dailyObj?.optJSONArray("temperature_2m_min")
            val rainProbs = dailyObj?.optJSONArray("precipitation_probability_max")
            val maxWinds = dailyObj?.optJSONArray("wind_speed_10m_max")

            val days = mutableListOf<WeatherDaySummary>()
            val count = dates?.length() ?: 0
            for (i in 0 until count) {
                val dCode = codes?.optInt(i, 0) ?: 0
                val (dEn, dBn, dHi) = decodeWmoCode(dCode)
                days.add(
                    WeatherDaySummary(
                        date = dates?.optString(i).orEmpty(),
                        weatherCode = dCode,
                        conditionEn = dEn,
                        conditionBn = dBn,
                        conditionHi = dHi,
                        tempMaxC = maxTemps?.optDouble(i, curTemp) ?: curTemp,
                        tempMinC = minTemps?.optDouble(i, curTemp) ?: curTemp,
                        rainProbabilityPct = rainProbs?.optInt(i, 0) ?: 0,
                        windMaxKmh = maxWinds?.optDouble(i, wind) ?: wind
                    )
                )
            }

            val todayRainPct = days.firstOrNull()?.rainProbabilityPct ?: 0
            val alerts = detectAlerts(curCode, wind, curTemp, days.firstOrNull(), languageCode)
            val snapshot = LiveWeatherSnapshot(
                locationName = resolvedName,
                latitude = lat,
                longitude = lon,
                fetchedAtMs = System.currentTimeMillis(),
                currentTempC = curTemp,
                apparentTempC = apparent,
                humidityPct = humidity,
                windSpeedKmh = wind,
                rainProbabilityPct = todayRainPct,
                weatherCode = curCode,
                conditionEn = cEn,
                conditionBn = cBn,
                conditionHi = cHi,
                daily = days,
                alerts = alerts
            )
            WeatherFetchResult.Success(
                snapshot = snapshot,
                spokenSummary = formatSpokenSummary(snapshot, scope, languageCode)
            )
        } catch (e: Exception) {
            WeatherFetchResult.Error(
                "Could not fetch live weather: ${e.localizedMessage ?: "network error"}",
                "network_error"
            )
        }
    }

    private fun httpGetJson(url: URL): JSONObject? {
        // Strict SSRF allowlist: only official Open-Meteo HTTPS hosts
        if (url.protocol != "https" || (url.host != FORECAST_HOST && url.host != GEOCODE_HOST)) {
            return null
        }
        val conn = (url.openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 7000
            readTimeout = 7000
            setRequestProperty("Accept", "application/json")
        }
        return try {
            if (conn.responseCode !in 200..299) return null
            val body = conn.inputStream.bufferedReader().use { it.readText() }
            JSONObject(body)
        } finally {
            conn.disconnect()
        }
    }
}
