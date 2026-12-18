from django.contrib import admin
from django.urls import path
from api.views import (
    CurrentUserView,
    HealthCheckView,
    LoginView,
    LogoutView,
    PlanRouteView,
    RegisterView,
    SavedTripDetailView,
    SavedTripListCreateView,
)

urlpatterns = [
    path("", HealthCheckView.as_view()),
    path("api/health/", HealthCheckView.as_view()),
    path("admin/", admin.site.urls),
    path("api/auth/register/", RegisterView.as_view()),
    path("api/auth/login/", LoginView.as_view()),
    path("api/auth/logout/", LogoutView.as_view()),
    path("api/auth/me/", CurrentUserView.as_view()),
    path("api/trips/", SavedTripListCreateView.as_view()),
    path("api/trips/<int:trip_id>/", SavedTripDetailView.as_view()),
    path("api/routes/", PlanRouteView.as_view()),
]
