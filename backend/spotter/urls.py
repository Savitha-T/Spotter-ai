from django.contrib import admin
from django.urls import path
from api.views import HealthCheckView, PlanRouteView

urlpatterns = [
    path("", HealthCheckView.as_view()),
    path("api/health/", HealthCheckView.as_view()),
    path("admin/", admin.site.urls),
    path("api/routes/", PlanRouteView.as_view()),
]
