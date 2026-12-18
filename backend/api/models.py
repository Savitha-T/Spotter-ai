from django.conf import settings
from django.db import models


class SavedTrip(models.Model):
    """Stores a user's saved route search and recommendation summary."""

    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="saved_trips",
    )
    origin = models.CharField(max_length=250)
    destination = models.CharField(max_length=250)
    departure = models.DateTimeField()
    load_weight = models.FloatField()
    interval_miles = models.PositiveSmallIntegerField(default=25)
    recommended_route_id = models.CharField(max_length=32, blank=True, null=True)
    recommended_route_name = models.CharField(max_length=64, blank=True, default="")
    distance_miles = models.FloatField(null=True, blank=True)
    duration_minutes = models.FloatField(null=True, blank=True)
    safe = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at"]

    def to_dict(self):
        return {
            "id": self.id,
            "origin": self.origin,
            "destination": self.destination,
            "departure": self.departure.isoformat().replace("+00:00", "Z"),
            "loadWeight": self.load_weight,
            "intervalMiles": self.interval_miles,
            "recommendedRouteId": self.recommended_route_id,
            "recommendedRouteName": self.recommended_route_name,
            "distanceMiles": self.distance_miles,
            "durationMinutes": self.duration_minutes,
            "safe": self.safe,
            "createdAt": self.created_at.isoformat().replace("+00:00", "Z"),
        }
